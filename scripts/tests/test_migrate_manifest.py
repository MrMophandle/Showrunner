"""migrate-manifest.py: a qwen3 tts-script.json becomes an elevenlabs one in place, with the cast
rebuilt from the Canon cast index and the segments untouched (spec decision 12)."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "migrate-manifest.py"

# Deliberately unsorted keys: the segments must keep their key order and values exactly.
SEGMENTS_TEXT = (
    '[{"speaker": "narrator", "i": 1, "text": "Dusk.", "seed": 7, "gap_ms": 400},'
    ' {"i": 2, "speaker": "the Warden", "text": "Go on up.", "fx_override": "none", "cutoff": true}]'
)

INDEX = {"cast": {
    "narrator": {"name": "Narrator", "voice": {
        "voice_id": "v-narr", "direction": "calm", "model": "eleven_multilingual_v2",
        "fx": "warm", "gain_db": -1.5, "ref": "r.wav", "ref_text": "hello"}},
    "warden": {"name": "the Warden", "voice": {"voice_id": "v-ward", "direction": "dry"}},
}}


def _episode(root: Path, cast_names=("narrator", "the Warden")) -> Path:
    cast = {n: {"ref": f"{n}.wav", "ref_text": "x", "direction": "old"} for n in cast_names}
    head = json.dumps({"episode": "ep01", "engine": "qwen3", "cast": cast})
    ep = root / "Production/ep01"
    (ep / "audio/segments").mkdir(parents=True)
    manifest = ep / "tts-script.json"
    manifest.write_text(head[:-1] + ', "segments": ' + SEGMENTS_TEXT + "}", encoding="utf-8")
    (root / "Canon").mkdir(exist_ok=True)
    (root / "Canon/cast.json").write_text(json.dumps(INDEX), encoding="utf-8")
    seg = ep / "audio/segments"
    for name in ("seg_0001.wav", "seg_0002.wav", "requests.json"):
        (seg / name).write_bytes(b"old")
    (ep / "audio/qc-credits.json").write_text("{}", encoding="utf-8")
    return manifest


def _run(root: Path, *args: str):
    return subprocess.run([sys.executable, str(SCRIPT), *args, "--show-root", str(root)],
                          capture_output=True, text=True)


def test_migration_flips_engine_rebuilds_cast_and_keeps_segments_identical(show_root: Path) -> None:
    manifest = _episode(show_root)
    before = json.loads(manifest.read_text())
    done = _run(show_root, "ep01")
    assert done.returncode == 0, done.stdout + done.stderr
    after = json.loads(manifest.read_text())
    assert after["engine"] == "elevenlabs"
    assert after["episode"] == "ep01"
    assert after["segments"] == before["segments"]
    assert [list(s) for s in after["segments"]] == [list(s) for s in before["segments"]]
    assert after["cast"]["narrator"] == {
        "voice_id": "v-narr", "direction": "calm", "model": "eleven_multilingual_v2",
        "fx": "warm", "gain_db": -1.5}
    assert after["cast"]["the Warden"] == {"voice_id": "v-ward", "direction": "dry"}
    for entry in after["cast"].values():
        assert "ref" not in entry and "ref_text" not in entry


def test_unknown_speaker_aborts_naming_it_before_touching_anything(show_root: Path) -> None:
    manifest = _episode(show_root, ("narrator", "Ghost", "the Warden"))
    original = manifest.read_bytes()
    done = _run(show_root, "ep01")
    assert done.returncode != 0
    assert "Ghost" in done.stdout + done.stderr
    assert manifest.read_bytes() == original
    seg = show_root / "Production/ep01/audio/segments"
    assert sorted(p.name for p in seg.iterdir()) == ["requests.json", "seg_0001.wav", "seg_0002.wav"]
    assert (show_root / "Production/ep01/audio/qc-credits.json").exists()


def test_index_entry_without_a_voice_id_aborts_before_touching_anything(show_root: Path) -> None:
    manifest = _episode(show_root)
    idx = json.loads((show_root / "Canon/cast.json").read_text())
    del idx["cast"]["warden"]["voice"]["voice_id"]
    (show_root / "Canon/cast.json").write_text(json.dumps(idx))
    original = manifest.read_bytes()
    done = _run(show_root, "ep01")
    assert done.returncode != 0
    assert "the Warden" in done.stdout + done.stderr
    assert manifest.read_bytes() == original
    assert (show_root / "Production/ep01/audio/segments/seg_0001.wav").exists()


def test_stale_segments_ledger_and_qc_credits_are_listed_and_deleted(show_root: Path) -> None:
    _episode(show_root)
    ep = show_root / "Production/ep01"
    done = _run(show_root, "ep01")
    assert done.returncode == 0, done.stdout + done.stderr
    for name in ("seg_0001.wav", "seg_0002.wav", "requests.json", "qc-credits.json"):
        assert name in done.stdout
    assert "deleted 4 files" in done.stdout
    assert list((ep / "audio/segments").iterdir()) == []
    assert not (ep / "audio/qc-credits.json").exists()


def test_dry_run_prints_cast_and_deletions_and_writes_nothing(show_root: Path) -> None:
    manifest = _episode(show_root)
    original = manifest.read_bytes()
    done = _run(show_root, "ep01", "--dry-run")
    assert done.returncode == 0, done.stdout + done.stderr
    assert '"voice_id": "v-narr"' in done.stdout
    for name in ("seg_0001.wav", "requests.json", "qc-credits.json"):
        assert name in done.stdout
    assert manifest.read_bytes() == original
    ep = show_root / "Production/ep01"
    assert len(list((ep / "audio/segments").iterdir())) == 3
    assert (ep / "audio/qc-credits.json").exists()
    assert list(ep.glob("*.tmp")) == []


def test_missing_episode_id_exits_with_usage(show_root: Path) -> None:
    done = _run(show_root)
    assert done.returncode != 0
    assert "episode" in done.stdout + done.stderr
