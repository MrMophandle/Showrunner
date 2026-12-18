"""audition: render candidate library voices on a character's real script lines (spec 2026-12-13
cast-audition §5.3 and §6.3).

  audition.py render --character <slug> [--voice <id-or-url>] [--show-root <path>]
                     [--episode <id>] [--text <file>] [--fx "<ffmpeg -af chain>"] [--lines N]
                     [--model <id>]
      Pull the character's longest quoted lines (N, default 3) from an episode script, render them
      through the elevenlabs engine seam on each candidate voice (--model overrides the engine
      default, so a seat that will be filed with a model override is judged on that model's sound;
      the model used is recorded in the log), run the optional fx chain exactly
      as tts-generate.py does (ffmpeg -af; no gain, because the voice is not filed), and write
      Production/casting/<slug>/<voice_id>-take<N>.wav. With --voice omitted, every voice in
      Production/casting/<slug>/shortlist.json renders; with it, only that voice (a bare id or a
      pasted elevenlabs.io library URL). A voice not yet in the account is added first, and the add
      is logged. Every voice rendered appends one entry to audition-log.json beside the takes.
      SPENDS CREDITS. A billed render is never re-sent.

  audition.py file --character <slug> --voice <id> --direction "<text>" --episode <id>
                   [--fx "<chain>"] [--model <id>] [--no-calibrate] [--keep-voices] [--force]
                   [--show-root <path>]
      File the named voice onto the character's seat in Canon/cast.json (the whole entry when none
      exists, its name/kind/speaks taken from the episode outline's `## Cast` line), mark the
      audition log's verdicts, delete the losing voices this audition added to the account (never
      one another seat uses; --keep-voices keeps them all), calibrate the seat, and commit.

The script never chooses a voice: `render` only renders, and `file` requires an explicit --voice.
--show-root defaults to the working directory. Reads ELEVENLABS_API_KEY from the environment.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
from datetime import datetime, timezone

import numpy as np
import soundfile as sf

from lib import castindex
from lib import showconfig as sc
from lib.engines import EngineError
from lib.engines import elevenlabs as el

API_ROOT = "https://api.elevenlabs.io"
SR = 24000
LINE_GAP_S = 0.4
_QUOTED = re.compile(r'"([^"\n]+)"|“([^”\n]+)”')


def fail(msg: str):
    sys.exit(f"audition: {msg}")


# ---- pure helpers ---------------------------------------------------------------------------

def parse_voice_ref(ref: str) -> str:
    """A bare voice id passes through; an elevenlabs.io URL yields its voiceId query parameter,
    or else its last path segment."""
    ref = ref.strip()
    if "://" not in ref and "elevenlabs.io" not in ref:
        return ref
    parsed = urllib.parse.urlparse(ref if "://" in ref else "https://" + ref)
    query = urllib.parse.parse_qs(parsed.query)
    for key in ("voiceId", "voice_id"):
        if query.get(key):
            return query[key][0]
    segments = [s for s in parsed.path.split("/") if s]
    if not segments:
        raise ValueError(f"no voice id found in {ref}")
    return segments[-1]


def _checked_voice_id(ref: str) -> str:
    """parse_voice_ref plus a fence: the id becomes part of take filenames, so it must be plain."""
    vid = parse_voice_ref(ref)
    if not re.fullmatch(r"[A-Za-z0-9_-]+", vid):
        fail(f"{vid!r} is not a valid voice id (letters, digits, - and _ only)")
    return vid


def extract_lines(script_md: str, display_name: str, n: int) -> list[str]:
    """Quoted spans from the paragraphs where display_name appears outside quotes. Returns the n
    longest, kept in script order; an empty list when the name never speaks."""
    name = re.compile(rf"(?<!\w){re.escape(display_name)}(?!\w)")
    found: list[str] = []
    for para in re.split(r"\n\s*\n", script_md):
        spans = [(m.group(1) or m.group(2)).strip() for m in _QUOTED.finditer(para)]
        if spans and name.search(_QUOTED.sub(" ", para)):
            found.extend(spans)
    keep = sorted(range(len(found)), key=lambda k: -len(found[k]))[:max(n, 0)]
    return [found[k] for k in sorted(keep)]


# ---- account ----------------------------------------------------------------------------------

def _headers() -> dict:
    key = os.environ.get("ELEVENLABS_API_KEY")
    if not key:
        fail("ELEVENLABS_API_KEY is not set in the environment")
    return {"xi-api-key": key, "content-type": "application/json", "accept": "application/json"}


def ensure_voice(voice_id: str, owner_id: str | None, log: dict) -> None:
    """Make voice_id usable on the account. Already there is a no-op; a 404 means it is not, so it
    is added from the shared library under owner_id and the add is recorded in log."""
    headers = _headers()
    vid = urllib.parse.quote(voice_id, safe="")
    status, _, raw = el.transport(f"{API_ROOT}/v1/voices/{vid}", None, headers)
    if status == 200:
        return
    # The live API signals "not in the workspace" as 400 with code voice_not_found
    # (observed 2026-12-18), not as the 404 its docs suggest; both mean: add it.
    absent = status == 404
    if status == 400:
        try:
            absent = json.loads(raw)["detail"]["code"] == "voice_not_found"
        except (ValueError, KeyError, TypeError):
            pass
    if not absent:
        fail(f"voice lookup for {voice_id} returned HTTP {status}: "
             f"{raw[:200].decode('utf-8', errors='replace')}")
    if not owner_id:
        fail(f"voice {voice_id} is not in the account and no public_owner_id is known for it; "
             "pick it from the console shortlist (which records the owner) before rendering")
    oid = urllib.parse.quote(owner_id, safe="")
    status, _, raw = el.transport(f"{API_ROOT}/v1/voices/add/{oid}/{vid}",
                                  {"new_name": log.get("name") or voice_id}, headers)
    text = raw.decode("utf-8", errors="replace")
    if status != 200:
        fail(f"adding voice {voice_id} returned HTTP {status}: {text[:200]}")
    log["added"] = True  # set before any check below, so the caller can record the add
    log["slots_note"] = text[:300]
    print(f"added voice {voice_id} to the account; response: {text[:300]}")
    try:
        returned = json.loads(raw).get("voice_id")
    except (ValueError, AttributeError):
        returned = None
    if returned and returned != voice_id:
        fail(f"the add returned account voice id {returned}, which differs from the library "
             f"voice id {voice_id}; the add is logged, but render cannot proceed under "
             "either id until that is resolved by hand")


# ---- render -----------------------------------------------------------------------------------

def _read_json(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError) as err:
        fail(f"cannot read {path}: {err}")
    if not isinstance(doc, dict):
        fail(f"{path} must be a JSON object")
    return doc


def _write_json(path: str, doc: dict) -> None:
    """Write-then-rename, so a crash mid-write leaves the previous log intact."""
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)


def _display_name(cfg: dict, root: str, slug: str) -> str:
    try:
        entry = castindex.load(cfg, root)["cast"].get(slug)
    except (FileNotFoundError, ValueError):
        entry = None
    if isinstance(entry, dict) and entry.get("name"):
        return entry["name"]
    return " ".join(w.capitalize() for w in slug.split("-"))


def _resolve_lines(args, cfg: dict, root: str, name: str) -> list[str]:
    if args.text:
        with open(args.text, encoding="utf-8") as f:
            text = f.read().strip()
        return [text] if text else []
    episodes = os.path.join(root, str(sc.value(cfg, "episodesDir", default="Episodes")))
    if args.episode:
        candidates = [args.episode]
    elif os.path.isdir(episodes):
        candidates = sorted((d for d in os.listdir(episodes)
                             if os.path.isdir(os.path.join(episodes, d))), reverse=True)
    else:
        candidates = []
    for ep in candidates:
        script = os.path.join(episodes, ep, "script.md")
        if os.path.exists(script):
            with open(script, encoding="utf-8") as f:
                lines = extract_lines(f.read(), name, args.lines)
            if lines:
                return lines
    return []


def _next_take(casting_dir: str, voice_id: str) -> int:
    pat = re.compile(rf"{re.escape(voice_id)}-take(\d+)\.wav")
    taken = [int(m.group(1)) for f in os.listdir(casting_dir) if (m := pat.fullmatch(f))]
    return max(taken, default=0) + 1


def _apply_fx(arr: np.ndarray, fx: str) -> np.ndarray:
    """The fx pass exactly as tts-generate.py runs it: temp WAV through ffmpeg -af, read back."""
    with tempfile.TemporaryDirectory() as td:
        sf.write(f"{td}/a.wav", arr, SR)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", f"{td}/a.wav", "-af", fx,
                        f"{td}/b.wav"], check=True)
        out, _ = sf.read(f"{td}/b.wav")
    return np.asarray(out, dtype=np.float64)


def cmd_render(args) -> None:
    root = os.path.abspath(args.show_root)
    cfg = sc.load(root)
    slug = args.character
    name = _display_name(cfg, root, slug)
    lines = _resolve_lines(args, cfg, root, name)
    if not lines:
        fail(f"no lines found for {name}: no episode script has quoted speech attributed to "
             "that name; pass --text <file> with the material to render")

    prod = str(sc.value(cfg, "productionDir", default="Production"))
    casting_dir = os.path.join(root, prod, "casting", slug)
    os.makedirs(casting_dir, exist_ok=True)

    model = args.model or el.DEFAULT_MODEL
    shortlist: dict[str, dict] = {}
    shortlist_file = os.path.join(casting_dir, "shortlist.json")
    if os.path.exists(shortlist_file):
        for i, v in enumerate(_read_json(shortlist_file).get("voices", [])):
            if not isinstance(v, dict) or not v.get("voice_id"):
                fail(f"{shortlist_file}: voices[{i}] has no voice_id; fix or remove that entry")
            shortlist[v["voice_id"]] = v
    if args.voice:
        voice_ids = [_checked_voice_id(args.voice)]
    elif shortlist:
        voice_ids = list(shortlist)
    else:
        fail(f"no --voice given and no shortlist at {shortlist_file}")

    log_file = os.path.join(casting_dir, "audition-log.json")
    log = _read_json(log_file) if os.path.exists(log_file) else {}
    log.setdefault("auditions", [])

    for vid in voice_ids:
        meta = shortlist.get(vid, {})
        scratch = tempfile.mkdtemp(prefix=".scratch-", dir=casting_dir)
        try:
            try:
                synth = el.make({slug: {"voice_id": vid, "model": model}},
                                {"sr": SR, "cfg": cfg, "base": scratch})
            except EngineError as err:
                fail(str(err))
            entry = {"voice_id": vid, "name": meta.get("name"),
                     "public_owner_id": meta.get("public_owner_id"), "added": False,
                     "date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                     "lines": lines, "fx": args.fx, "model": model, "verdict": None}
            try:
                ensure_voice(vid, meta.get("public_owner_id"), entry)
            finally:
                # An add changes the account's slot count whether or not the render that follows
                # succeeds, so it is recorded now, before anything else can fail.
                if entry["added"]:
                    log["auditions"].append(entry)
                    _write_json(log_file, log)
            pieces: list[np.ndarray] = []
            for k, line in enumerate(lines, 1):
                if pieces:
                    pieces.append(np.zeros(int(SR * LINE_GAP_S)))
                pieces.append(np.asarray(synth(line, {"voice_id": vid, "model": model}, None,
                                               seed=0, i=k), dtype=np.float64))
            arr = np.concatenate(pieces)
            if args.fx:
                arr = _apply_fx(arr, args.fx)
            out = os.path.join(casting_dir, f"{vid}-take{_next_take(casting_dir, vid)}.wav")
            sf.write(out, arr, SR)
            if not any(e is entry for e in log["auditions"]):  # else already recorded at the add
                log["auditions"].append(entry)
            _write_json(log_file, log)
            print(f"{vid} -> {out}")
        finally:
            shutil.rmtree(scratch, ignore_errors=True)


# ---- file -------------------------------------------------------------------------------------

_CAST_LINE = re.compile(r"^- (.+?) \(([^)]*)\)\s*$")
SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
COMMIT_TRAILER = "Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
SEAT_ORDER = ("name", "kind", "speaks", "debut", "sheet", "voice")


def parse_cast_section(outline: str) -> list[tuple[str, list[str]]]:
    """(name, tags) for each `- <Name> (<tag>, <tag>)` line under the outline's `## Cast`
    heading. Mirrors engine/src/needs.ts parseCastSection: any heading ends the section, blank
    and whole-line HTML-comment lines are layout, and a line off the grammar is skipped here
    (the engine reports it; filing a character does not need it)."""
    found, in_section = [], False
    for line in outline.split("\n"):
        if re.match(r"^#{1,6} ", line):
            in_section = bool(re.match(r"^## Cast\b", line))
            continue
        if not in_section or not line.strip() or re.match(r"^<!--.*-->$", line.strip()):
            continue
        m = _CAST_LINE.match(line)
        if m:
            tags = [t.strip().lower() for t in m.group(2).split(",") if t.strip()]
            found.append((m.group(1).strip(), tags))
    return found


def _outline_line(outline: str, slug: str, existing: dict | None) -> tuple[str, list[str]] | None:
    wanted = {slug}
    if existing and existing.get("name"):
        wanted.add(castindex.slug_name(existing["name"]))
    for name, tags in parse_cast_section(outline):
        if castindex.slug_name(name) in wanted:
            return name, tags
    return None


def build_seat(old: dict | None, name: str, tags: list[str], episode: str, voice: dict,
               *, force: bool, say) -> dict:
    """The seat entry after filing. Refuses a seat that already has a voice unless force; a ruled
    silence (voice null, silent true) is promoted without force, loudly. The new voice block is
    built fresh, so nothing of the old one (a stale gain_db above all) carries over."""
    seat = dict(old or {})
    old_voice = seat.get("voice")
    if isinstance(old_voice, dict) and (
            old_voice.get("voice_id") or "LOCKED" in str(old_voice.get("status", "")).upper()):
        old_id = old_voice.get("voice_id") or "(none; a legacy cloned voice)"
        if not force:
            fail(f"{name}'s seat is already voiced (voice_id {old_id}); nothing "
                 "was changed. Pass --force for a deliberate recast.")
        dropped = sorted(set(old_voice) - set(voice))
        say(f"--force: replacing voice_id {old_id} with {voice['voice_id']}; "
            f"the old voice block's {', '.join(dropped) or 'other keys'} are dropped "
            "(a stale gain_db would mis-level the new voice; calibrate re-measures it)")
    if seat.pop("silent", None):
        say(f"SILENT SEAT PROMOTED: {name} was ruled silent (silent: true) and now has a voice; "
            "the approved outline tags the character `speaks`, which ends the ruled silence")
    if "kind" not in seat:
        kind = next((t for t in tags if t in ("guest", "recurring")), None)
        if kind is None:
            fail(f"the outline's cast line for {name} carries neither a guest nor a recurring "
                 "tag, so the seat's kind cannot be derived")
        seat["kind"] = kind
    seat.setdefault("name", name)
    seat["speaks"] = True
    seat.setdefault("debut", episode)
    seat.pop("status", None)  # canonical shape: status lives in the voice block only
    seat["voice"] = {**voice, "status": "LOCKED"}
    return {k: seat[k] for k in SEAT_ORDER if k in seat} | {
        k: v for k, v in seat.items() if k not in SEAT_ORDER}


def _delete_voice(voice_id: str) -> str | None:
    """None on success, else the reason the voice stays."""
    url = f"{API_ROOT}/v1/voices/{urllib.parse.quote(voice_id, safe='')}"
    try:
        status, _, raw = el.transport(url, None, _headers(), "DELETE")
    except EngineError as err:
        return str(err)
    if status != 200:
        return f"HTTP {status}: {raw[:200].decode('utf-8', errors='replace')}"
    return None


def cleanup_losers(log: dict, pick: str, protected: dict[str, str], keep_all: bool) -> None:
    """Write verdicts into log and delete the losers. A loser is a logged entry with added true
    whose voice is not the pick; one in `protected` (voice_id -> why) is kept, never deleted.
    Account hygiene never blocks a filing: a failed DELETE warns and the voice stays."""
    outcome: dict[str, str] = {}
    for e in log["auditions"]:
        vid = e["voice_id"]
        if vid == pick:
            e["verdict"] = "filed"
        elif e.get("added") and e.get("verdict") != "removed":
            if vid not in outcome:
                if keep_all:
                    outcome[vid] = "kept"
                elif vid in protected:
                    print(f"keeping voice {vid}: {protected[vid]}")
                    outcome[vid] = "kept"
                else:
                    why = _delete_voice(vid)
                    if why:
                        print(f"warning: could not remove voice {vid} from the account ({why}); "
                              "it stays, logged as kept", file=sys.stderr)
                    else:
                        print(f"removed voice {vid} from the account")
                    outcome[vid] = "kept" if why else "removed"
            e["verdict"] = outcome[vid]


def _spawn(argv: list[str], what: str, state: str, rerun: str) -> None:
    rc = subprocess.run(argv).returncode
    if rc != 0:
        fail(f"{what} exited {rc}. {state} Re-run: {rerun}")


def cmd_file(args) -> None:
    root = os.path.abspath(args.show_root)
    cfg = sc.load(root)
    slug, voice_id, ep = args.character, _checked_voice_id(args.voice), args.episode

    outline_path = os.path.join(root, str(sc.value(cfg, "episodesDir", default="Episodes")), ep,
                                "outline.md")
    if not os.path.exists(outline_path):
        fail(f"no outline at {outline_path}; --episode names the episode that parked on {slug}")
    with open(outline_path, encoding="utf-8") as f:
        outline = f.read()
    index = castindex.load(cfg, root)
    key = castindex.key_of(index, slug) or slug
    old = index["cast"].get(key)
    line = _outline_line(outline, key, old if isinstance(old, dict) else None)
    if line is None:
        fail(f"{slug} is not in {ep}'s outline `## Cast` section, so there is nothing to file; "
             "nothing was changed")
    name, tags = line
    if "speaks" not in tags:
        fail(f"the outline's cast line for {name} is not tagged `speaks` (tags: "
             f"{', '.join(tags) or 'none'}); nothing was changed")

    voice = {"voice_id": voice_id, "direction": args.direction}
    if args.fx:
        voice["fx"] = args.fx
    if args.model:
        voice["model"] = args.model
    seat = build_seat(old if isinstance(old, dict) else None, name, tags, ep, voice,
                      force=args.force, say=print)
    sheet = seat.get("sheet")
    if not isinstance(sheet, str) or not sheet:
        print(f"warning: {key} has no sheet in the cast index; filed anyway, and "
              "cast-audit.py reports the gap", file=sys.stderr)
    elif not os.path.exists(sheet if os.path.isabs(sheet) else os.path.join(root, sheet)):
        print(f"warning: {key}'s sheet {sheet} is missing on disk; filed anyway, and "
              "cast-audit.py reports the gap", file=sys.stderr)

    # Voices that must survive cleanup: any other seat's, and the one this recast replaces.
    protected = {e["voice"]["voice_id"]: f"filed on seat {k}" for k, e in index["cast"].items()
                 if k != key and isinstance(e, dict) and isinstance(e.get("voice"), dict)
                 and e["voice"].get("voice_id")}
    if isinstance(old, dict) and isinstance(old.get("voice"), dict) and old["voice"].get("voice_id"):
        protected.setdefault(old["voice"]["voice_id"], f"the voice {key} had before this recast")

    index["cast"][key] = seat
    index_rel = castindex.index_path(cfg)
    index_file = index_rel if os.path.isabs(index_rel) else os.path.join(root, index_rel)
    _write_json(index_file, index)
    print(f"filed {key} (voice_id {voice_id}) in {index_rel}")

    prod = str(sc.value(cfg, "productionDir", default="Production"))
    # casting dirs are always keyed by the slugName slug (the console cannot resolve index keys)
    log_rel = os.path.join(prod, "casting", slug, "audition-log.json")
    log_file = os.path.join(root, log_rel)
    pick_name = voice_id
    if os.path.exists(log_file):
        log = _read_json(log_file)
        log.setdefault("auditions", [])
        pick_name = next((e["name"] for e in log["auditions"]
                          if e["voice_id"] == voice_id and e.get("name")), voice_id)
        cleanup_losers(log, voice_id, protected, args.keep_voices)
        _write_json(log_file, log)

    filed = f"The seat IS filed in {index_rel}."
    if not args.no_calibrate:
        _spawn([sys.executable, os.path.join(SCRIPTS_DIR, "elevenlabs-setup.py"), "calibrate",
                "--seat", key, "--show-root", root],
               "calibrate", filed + " The commit was not made.",
               f"elevenlabs-setup.py calibrate --seat {key}, then the commit")
    message = f"cast: {key} voiced ({pick_name})\n\n{COMMIT_TRAILER}"
    _spawn([sys.executable, os.path.join(SCRIPTS_DIR, "git-commit.py"), ep, "--message", message,
            "--show-root", root, "--", index_rel, log_rel],
           "git-commit", filed + " The log verdicts are written.",
           f"git-commit.py {ep} --message <msg> -- {index_rel} {log_rel}")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="audition.py", description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="command", required=True)
    r = sub.add_parser("render", help="render candidate voices on a character's real lines")
    r.add_argument("--character", required=True, help="the character's cast slug")
    r.add_argument("--voice", help="one voice id or elevenlabs.io library URL "
                                   "(default: every voice on the shortlist)")
    r.add_argument("--show-root", default=os.getcwd())
    r.add_argument("--episode", help="episode directory name under the episodes dir")
    r.add_argument("--text", help="file of custom text to render instead of script lines")
    r.add_argument("--fx", help="ffmpeg -af chain applied to each take")
    r.add_argument("--model", help="elevenlabs model id to audition with (default: the engine "
                   "default); a seat filed with file --model should be auditioned with the same")
    r.add_argument("--lines", type=int, default=3, help="how many of the longest lines (default 3)")
    r.set_defaults(func=cmd_render)
    f = sub.add_parser("file", help="file a chosen voice onto the character's cast seat")
    f.add_argument("--character", required=True, help="the character's cast slug")
    f.add_argument("--voice", required=True, help="the chosen voice id (never picked for you)")
    f.add_argument("--direction", required=True, help="the seat's delivery direction text")
    f.add_argument("--episode", required=True,
                   help="episode whose outline cast line validates the seat; becomes its debut")
    f.add_argument("--fx", help="ffmpeg -af chain stored on the seat's voice block")
    f.add_argument("--model", help="elevenlabs model id stored on the seat's voice block")
    f.add_argument("--no-calibrate", action="store_true", help="skip the single-seat calibrate")
    f.add_argument("--keep-voices", action="store_true",
                   help="leave every losing voice in the account")
    f.add_argument("--force", action="store_true", help="recast a seat that already has a voice")
    f.add_argument("--show-root", default=os.getcwd())
    f.set_defaults(func=cmd_file)
    return p


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
    except (sc.ShowConfigError, FileNotFoundError, EngineError) as err:
        fail(str(err))


if __name__ == "__main__":
    main()
