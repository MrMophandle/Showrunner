"""migrate-manifest: convert one episode's qwen3 tts-script.json to elevenlabs, in place.

Usage: migrate-manifest.py <episode> [--dry-run] [--show-root <path>]

The cast block is rebuilt from the Canon cast index (each speaker's `voice` block); `engine`
becomes "elevenlabs"; every other top-level key and every segment is carried over as loaded, so
season-2 episodes re-render on the new engine without replaying any pipeline gate (spec decision 12).

The WAVs under {base}/audio/segments/ (the stitching ledger requests.json included) and the QC
spend ledger {base}/audio/qc-credits.json are stale by definition once the voices change: left in
place, tts-generate would skip the old WAVs and the old ledger would feed old request ids into the
new render's seams. They are listed and deleted. The whole cast is validated before anything is
written or deleted, so an unknown speaker leaves the episode exactly as it was.
--dry-run prints the new cast block and the deletion list and touches nothing."""
import json, os, sys

from lib import castindex
from lib import showconfig as sc

USAGE = "usage: migrate-manifest.py <episode> [--dry-run] [--show-root <path>]"


def build_cast(old_cast: dict, index: dict) -> dict:
    """The new cast block, or SystemExit naming the first speaker the index cannot voice."""
    new = {}
    for speaker in old_cast:
        e = castindex.entry(index, speaker)
        voice = e.get("voice") if isinstance(e, dict) else None
        if not isinstance(voice, dict):
            sys.exit(f"migrate-manifest: speaker '{speaker}' is not in the cast index "
                     f"(or has no voice block); nothing written")
        vid = voice.get("voice_id")
        if not isinstance(vid, str) or not vid.strip():
            sys.exit(f"migrate-manifest: speaker '{speaker}' has no voice_id in the cast index; "
                     f"nothing written")
        entry = {"voice_id": vid, "direction": voice.get("direction", "")}
        for key in ("model", "fx", "gain_db"):
            if key in voice:
                entry[key] = voice[key]
        new[speaker] = entry
    return new


def stale_files(base: str) -> list[str]:
    seg_dir = f"{base}/audio/segments"
    found = []
    if os.path.isdir(seg_dir):
        found += [os.path.join(seg_dir, n) for n in sorted(os.listdir(seg_dir))
                  if os.path.isfile(os.path.join(seg_dir, n))]
    credits = f"{base}/audio/qc-credits.json"
    if os.path.isfile(credits):
        found.append(credits)
    return found


def main() -> None:
    root = os.path.abspath(sc.show_root(sys.argv))
    cfg = sc.load(root)
    os.chdir(root)
    args = sys.argv[1:]
    dry = "--dry-run" in args
    positional = [a for a in args if a != "--dry-run"]
    if len(positional) != 1:
        sys.exit(f"migrate-manifest: episode id missing or extra arguments ({USAGE})")
    base = f"{sc.production_dir(cfg)}/{positional[0]}"
    path = f"{base}/tts-script.json"
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)

    index = castindex.load(cfg, root)
    new_cast = build_cast(doc["cast"], index)   # exits here, before any write or delete
    stale = stale_files(base)

    print("new cast block:")
    print(json.dumps(new_cast, indent=2, ensure_ascii=False))
    print(f"files to delete ({len(stale)}):")
    for p in stale:
        print(f"  {p}")
    if dry:
        print("dry run: nothing written, nothing deleted")
        return

    doc["engine"] = "elevenlabs"
    doc["cast"] = new_cast
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)
    for p in stale:
        os.remove(p)
    print(f"migrated {path} to elevenlabs; deleted {len(stale)} files")


if __name__ == "__main__":
    try:
        main()
    except (sc.ShowConfigError, FileNotFoundError, ValueError, KeyError) as err:
        sys.exit(f"migrate-manifest: {err}")
