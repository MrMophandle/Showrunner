import json
from conftest import load_script, FIXTURES_DIR

pq = load_script("pace-qc.py")


def _elevenlabs_episode(tmp_path, monkeypatch, cap):
    cfg = json.loads((FIXTURES_DIR / "showrunner.json").read_text())
    cfg["audio"]["qcRerenderCreditCap"] = cap
    (tmp_path / "showrunner.json").write_text(json.dumps(cfg))
    base = tmp_path / "Production/ep99"
    (base / "audio/segments").mkdir(parents=True)
    text = " ".join(["word"] * 20)  # 20 words, 99 chars
    segs = [{"i": i, "speaker": "narrator", "text": text} for i in (1, 2, 3, 4)]
    (base / "tts-script.json").write_text(json.dumps({"engine": "elevenlabs", "segments": segs}))
    # segment 4 is far slower than the other three
    durs = {1: 8.0, 2: 8.0, 3: 8.0, 4: 16.0}
    (base / "audio/manifest.json").write_text(json.dumps(
        {"segments": [{"i": i, "duration_s": d} for i, d in durs.items()]}))
    for i in durs:
        (base / f"audio/segments/{i:04d}.wav").write_bytes(b"x")
    ffmpeg = []
    def fake_run(cmd, check):
        ffmpeg.append(cmd)
        open(cmd[-1], "wb").write(b"y")
    monkeypatch.setattr(pq.subprocess, "run", fake_run)
    resynths = []
    monkeypatch.setattr(pq, "resynth", lambda ep: resynths.append(ep))
    monkeypatch.setattr("sys.argv", ["pace-qc.py", "ep99", "--show-root", str(tmp_path)])
    return base, ffmpeg, resynths


def test_elevenlabs_refused_outlier_keeps_its_wav_and_goes_to_the_clamp(tmp_path, monkeypatch, capsys):
    base, ffmpeg, _ = _elevenlabs_episode(tmp_path, monkeypatch, cap=0)
    pq.main()
    out = capsys.readouterr().out
    assert "PACE_QC_OK (1 stubborn segments clamped)" in out
    assert (base / "audio/segments/0004.wav").exists()
    assert not (base / "audio/qc-credits.json").exists()
    assert json.loads((base / "tts-script.json").read_text())["segments"][3].get("seed") is None
    assert len(ffmpeg) == 1


def test_elevenlabs_accepted_outlier_is_charged_and_rerolled(tmp_path, monkeypatch, capsys):
    base, _, resynths = _elevenlabs_episode(tmp_path, monkeypatch, cap=1000)
    pq.main()
    assert "~49.5 credits" in capsys.readouterr().out
    assert json.loads((base / "audio/qc-credits.json").read_text())["spent"] > 0
    assert resynths

def test_kokoro_still_skips_with_the_new_message(tmp_path, monkeypatch, capsys):
    (tmp_path / "showrunner.json").write_text((FIXTURES_DIR / "showrunner.json").read_text())
    base = tmp_path / "Production/ep99"
    base.mkdir(parents=True)
    (base / "tts-script.json").write_text(json.dumps({"engine": "kokoro", "segments": []}))
    monkeypatch.setattr("sys.argv", ["pace-qc.py", "ep99", "--show-root", str(tmp_path)])
    pq.main()
    assert "PACE_QC_SKIP (engine has no sampling variance to QC)" in capsys.readouterr().out
