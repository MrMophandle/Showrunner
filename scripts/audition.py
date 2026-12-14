"""audition: render candidate library voices on a character's real script lines (spec 2026-12-13
cast-audition §5.3 and §6.3).

  audition.py render --character <slug> [--voice <id-or-url>] [--show-root <path>]
                     [--episode <id>] [--text <file>] [--fx "<ffmpeg -af chain>"] [--lines N]
      Pull the character's longest quoted lines (N, default 3) from an episode script, render them
      through the elevenlabs engine seam on each candidate voice, run the optional fx chain exactly
      as tts-generate.py does (ffmpeg -af; no gain, because the voice is not filed), and write
      Production/casting/<slug>/<voice_id>-take<N>.wav. With --voice omitted, every voice in
      Production/casting/<slug>/shortlist.json renders; with it, only that voice (a bare id or a
      pasted elevenlabs.io library URL). A voice not yet in the account is added first, and the add
      is logged. Every voice rendered appends one entry to audition-log.json beside the takes.
      SPENDS CREDITS. A billed render is never re-sent.

The script never chooses a voice and never writes the cast index; filing is a separate step.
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
    if status != 404:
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

    shortlist: dict[str, dict] = {}
    shortlist_file = os.path.join(casting_dir, "shortlist.json")
    if os.path.exists(shortlist_file):
        for v in _read_json(shortlist_file).get("voices", []):
            shortlist[v["voice_id"]] = v
    if args.voice:
        voice_ids = [parse_voice_ref(args.voice)]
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
                synth = el.make({slug: {"voice_id": vid}}, {"sr": SR, "cfg": cfg, "base": scratch})
            except EngineError as err:
                fail(str(err))
            entry = {"voice_id": vid, "name": meta.get("name"),
                     "public_owner_id": meta.get("public_owner_id"), "added": False,
                     "date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                     "lines": lines, "fx": args.fx, "verdict": None}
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
                pieces.append(np.asarray(synth(line, {"voice_id": vid}, None, seed=0, i=k),
                                         dtype=np.float64))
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
    r.add_argument("--lines", type=int, default=3, help="how many of the longest lines (default 3)")
    r.set_defaults(func=cmd_render)
    return p


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
    except (sc.ShowConfigError, FileNotFoundError) as err:
        fail(str(err))


if __name__ == "__main__":
    main()
