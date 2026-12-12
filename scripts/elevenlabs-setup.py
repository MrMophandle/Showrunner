"""elevenlabs-setup: the one-time setup steps behind the elevenlabs engine (spec 2026-12-12 §setup).

  elevenlabs-setup.py verify
      GET /v1/user/subscription; print tier, credits remaining and voice_slots_used. Run it before
      and after the first paid render: library voices must not consume voice slots.
  elevenlabs-setup.py dictionary --rules Canon/pronunciation.json
      POST the rules (minus any top-level "_note") to add-from-rules, then record the returned
      id and version_id at audio.elevenlabs.pronunciationDictionary in showrunner.json.
  elevenlabs-setup.py calibrate [--text S] [--seat KEY ...] [--force]
      Render one sample per voiced seat (SPENDS CREDITS, ~1,500 in all), pass it through the
      seat's fx chain, measure integrated LUFS, and write gain_db = round(target - measured, 1)
      into the seat's voice block; target is audio.voiceDesignLoudnessI. A seat that already has
      gain_db is refused, before anything is rendered, unless --force.
  elevenlabs-setup.py recast --mapping Canon/recast-2026-12-12.json [--dry-run] [--allow-partial]
      Rewrite each mapped seat's voice block to {voice_id, model?, direction, fx?, gain_db?,
      status: "LOCKED"}, dropping ref, ref_text, speed and temperature; every other key of the
      existing block (fx, gain_db, registers, note, ...) is kept as is. Also sets the index's
      audio.engine to "elevenlabs" and drops a stale qwen audio.model; other audio keys stay.

Every subcommand takes --show-root <path> (default: the working directory) and, where it calls
the API, reads ELEVENLABS_API_KEY from the environment. Only calibrate and the dictionary POST
cost anything; verify is a read.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

from lib import castindex
from lib import showconfig as sc
from lib.engines import EngineError
from lib.engines import elevenlabs as el

API_ROOT = "https://api.elevenlabs.io"
CALIBRATION_TEXT = ("The manifest said forty-four souls, and the manifest was correct when it was "
                    "set. What the lane took after that, nobody wrote down, and nobody read it back.")


def _headers() -> dict:
    key = os.environ.get("ELEVENLABS_API_KEY")
    if not key:
        sys.exit("elevenlabs-setup: ELEVENLABS_API_KEY is not set in the environment")
    return {"xi-api-key": key, "content-type": "application/json", "accept": "application/json"}


def _call(path: str, body: dict | None):
    """One API call through the engine's transport seam; any status but 200 ends the run."""
    status, _, raw = el.transport(API_ROOT + path, body, _headers())
    if status != 200:
        sys.exit(f"elevenlabs-setup: {path} returned HTTP {status}: "
                 f"{raw[:200].decode('utf-8', errors='replace')}")
    try:
        return json.loads(raw)
    except ValueError as err:
        sys.exit(f"elevenlabs-setup: {path} returned a body that is not JSON ({err})")


def _write_json(path: str, doc: dict) -> None:
    """Write-then-rename, so a crash mid-write leaves the previous file intact."""
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)


def _index_file(cfg: dict, root: str) -> str:
    rel = castindex.index_path(cfg)
    return rel if os.path.isabs(rel) else os.path.join(root, rel)


def _load_json(root: str, rel: str) -> dict:
    path = rel if os.path.isabs(rel) else os.path.join(root, rel)
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError) as err:
        sys.exit(f"elevenlabs-setup: cannot read {rel}: {err}")
    if not isinstance(doc, dict):
        sys.exit(f"elevenlabs-setup: {rel} must be a JSON object")
    return doc


# ---- verify ---------------------------------------------------------------------------------

def cmd_verify(args, cfg, root) -> None:
    sub = _call("/v1/user/subscription", None)
    limit, used = sub.get("character_limit"), sub.get("character_count")
    remaining = limit - used if isinstance(limit, (int, float)) and isinstance(used, (int, float)) \
        else "unknown"
    print(f"tier: {sub.get('tier', 'unknown')}")
    print(f"credits remaining: {remaining} (used {used} of {limit})")
    print(f"voice_slots_used: {sub.get('voice_slots_used', 'unknown')} "
          f"(limit {sub.get('voice_limit', 'unknown')})")


# ---- dictionary -----------------------------------------------------------------------------

def cmd_dictionary(args, cfg, root) -> None:
    body = {k: v for k, v in _load_json(root, args.rules).items() if k != "_note"}
    result = _call("/v1/pronunciation-dictionaries/add-from-rules", body)
    if not result.get("id") or not result.get("version_id"):
        sys.exit(f"elevenlabs-setup: response carried no id/version_id: {result}")
    locator = {"id": result["id"], "version_id": result["version_id"]}
    cfg.setdefault("audio", {}).setdefault("elevenlabs", {})["pronunciationDictionary"] = locator
    _write_json(os.path.join(root, sc.SHOW_CONFIG_FILE), cfg)
    print(f"pronunciation dictionary {locator['id']} version {locator['version_id']} "
          f"recorded in {sc.SHOW_CONFIG_FILE}")


# ---- calibrate ------------------------------------------------------------------------------

def apply_fx(src: str, fx: str, dst: str) -> None:
    """Run the seat's ffmpeg filter chain, the same invocation tts-generate uses."""
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", src, "-af", fx, dst], check=True)


def measure_lufs(wav_path: str) -> float:
    """Integrated loudness of a file, from the `Input Integrated` line of loudnorm's summary."""
    proc = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", wav_path, "-af",
                           "loudnorm=print_format=summary", "-f", "null", "-"],
                          capture_output=True, text=True)
    m = re.search(r"Input Integrated:\s*(-?[\d.]+)\s*LUFS", proc.stderr or "")
    if not m:
        raise RuntimeError(f"could not read integrated loudness for {wav_path} "
                           f"(ffmpeg exit {proc.returncode})")
    return float(m.group(1))


def _voiced(index: dict) -> dict:
    return {k: e["voice"] for k, e in index["cast"].items()
            if isinstance(e.get("voice"), dict) and e["voice"].get("voice_id")}


def cmd_calibrate(args, cfg, root) -> None:
    index_file = _index_file(cfg, root)
    index = castindex.load(cfg, root)
    seats = _voiced(index)
    if not seats:
        # Before recast no block carries a voice_id, so there is nothing to render; exiting zero
        # here let the operator believe calibration had run (final review I2).
        sys.exit("elevenlabs-setup: no seat in the cast index has a voice_id, so there is nothing "
                 "to calibrate. Run `elevenlabs-setup.py recast --mapping <file>` first, then "
                 "calibrate.")
    if args.seat:
        missing = [s for s in args.seat if s not in seats]
        if missing:
            sys.exit(f"elevenlabs-setup: no voiced seat named {', '.join(missing)}")
        seats = {s: seats[s] for s in args.seat}
    done = sorted(s for s, v in seats.items() if "gain_db" in v)
    if done and not args.force:
        sys.exit(f"elevenlabs-setup: {', '.join(done)} already calibrated (gain_db set); "
                 "nothing was rendered. Re-run with --force to spend the credits again, or "
                 "limit the run with --seat.")
    target = float(sc.value(cfg, "audio", "voiceDesignLoudnessI"))
    with tempfile.TemporaryDirectory() as td:
        # Stitching ledger and samples go in the tmp dir, never into an episode.
        synth = el.make(seats, {"base": td, "sr": el.OUTPUT_SR, "cfg": cfg})
        for seat, block in seats.items():
            arr = synth(args.text, block, None)
            raw = os.path.join(td, f"{seat}.wav")
            sf.write(raw, np.asarray(arr), el.OUTPUT_SR)
            measured_path = raw
            if block.get("fx"):
                measured_path = os.path.join(td, f"{seat}.fx.wav")
                apply_fx(raw, block["fx"], measured_path)
            measured = measure_lufs(measured_path)
            gain = round(target - measured, 1)
            block["gain_db"] = gain
            _write_json(index_file, index)  # each seat is paid for; keep it if a later one fails
            print(f"{seat}: measured {measured:.1f} LUFS, target {target:.1f}, gain_db {gain:+.1f}")


# ---- recast ---------------------------------------------------------------------------------

RETIRED_KEYS = ("ref", "ref_text", "speed", "temperature")


def _recast_block(old: dict, entry: dict) -> dict:
    """Copy the existing block, drop the four retired keys, then set what the mapping owns.
    Everything else (fx, gain_db, registers, note, future keys) survives untouched."""
    block = {k: v for k, v in old.items() if k not in RETIRED_KEYS}
    block["voice_id"] = entry["voice_id"]
    if entry.get("model"):
        block["model"] = entry["model"]
    block["direction"] = entry.get("direction") or old.get("direction", "")
    block["status"] = "LOCKED"
    return block


def cmd_recast(args, cfg, root) -> None:
    mapping = {k: v for k, v in _load_json(root, args.mapping).items() if not k.startswith("_")}
    index_file = _index_file(cfg, root)
    index = castindex.load(cfg, root)
    problems = []
    for seat, entry in mapping.items():
        old = (index["cast"].get(seat) or {}).get("voice")
        if not isinstance(old, dict):
            problems.append(f"{seat}: no voice block in the cast index")
        elif not isinstance(entry, dict) or not entry.get("voice_id"):
            problems.append(f"{seat}: mapping entry has no voice_id")
    unmapped = sorted(k for k, e in index["cast"].items()
                      if isinstance(e.get("voice"), dict) and k not in mapping)
    if unmapped:
        line = f"voiced seats not in mapping: {', '.join(unmapped)}"
        if not args.allow_partial:
            problems.append(line + " (pass --allow-partial to leave them as they are)")
        else:
            print(f"warning: {line}", file=sys.stderr)
    if problems:
        sys.exit("elevenlabs-setup: recast refused, nothing written:\n  " + "\n  ".join(problems))
    for seat, entry in mapping.items():
        old = index["cast"][seat]["voice"]
        new = _recast_block(old, entry)
        index["cast"][seat]["voice"] = new
        dropped = sorted(set(old) - set(new))
        print(f"{seat}: voice_id {old.get('voice_id', '(none)')} -> {new['voice_id']}, "
              f"model {new.get('model', el.DEFAULT_MODEL + ' (default)')}, "
              f"direction {'overridden' if entry.get('direction') else 'kept'}, "
              f"dropped {', '.join(dropped) or 'nothing'}")
    # The cast index names the engine that synthesises it; recast is what makes that elevenlabs
    # (final review I1). A qwen `model` key under audio names a model the new engine never reads.
    audio = index.setdefault("audio", {})
    old_engine = audio.get("engine", "(none)")
    audio["engine"] = "elevenlabs"
    stale_model = audio.pop("model", None)
    print(f"audio.engine: {old_engine} -> elevenlabs"
          + (f"; audio.model {stale_model} removed" if stale_model is not None else ""))
    if args.dry_run:
        print(f"dry run: {len(mapping)} seats would change; nothing written")
        return
    _write_json(index_file, index)
    print(f"{len(mapping)} seats rewritten in {os.path.relpath(index_file, root)}")


# ---- entry ----------------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    root = os.path.abspath(sc.show_root(argv))
    ap = argparse.ArgumentParser(prog="elevenlabs-setup", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("verify")
    d = sub.add_parser("dictionary")
    d.add_argument("--rules", required=True)
    c = sub.add_parser("calibrate")
    c.add_argument("--text", default=CALIBRATION_TEXT)
    c.add_argument("--seat", action="append", help="limit to one seat key; repeatable")
    c.add_argument("--force", action="store_true", help="re-render seats that already have gain_db")
    r = sub.add_parser("recast")
    r.add_argument("--mapping", required=True)
    r.add_argument("--dry-run", action="store_true")
    r.add_argument("--allow-partial", action="store_true",
                   help="proceed although some voiced seats are missing from the mapping")
    args = ap.parse_args(argv)
    cfg = sc.load(root)
    {"verify": cmd_verify, "dictionary": cmd_dictionary,
     "calibrate": cmd_calibrate, "recast": cmd_recast}[args.cmd](args, cfg, root)


if __name__ == "__main__":
    try:
        main()
    except (sc.ShowConfigError, EngineError, FileNotFoundError, ValueError) as err:
        sys.exit(f"elevenlabs-setup: {err}")
