"""ElevenLabs request stitching (spec 2026-12-12 §Data flow "Stitching", plan Task 4). Every test
replaces elevenlabs.transport with a scripted fake and elevenlabs.time.sleep with a recorder, so no
test touches the network, spends credits, or waits. The API key is a dummy set per test. Each test
renders into its own tmp_path, so the ledger at {base}/audio/segments/requests.json starts empty."""
import json

import pytest

from lib.engines import elevenlabs as el
from test_elevenlabs_synth import CAST, SR, canned, install

SABLE = CAST["sable"]
MUTE = CAST["the-mute"]


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "dummy-test-key")
    monkeypatch.setattr(el.time, "sleep", lambda s: None)


def ok(request_id):
    return (200, {"request-id": request_id}, canned())


def ctx(base):
    return {"base": str(base), "sr": SR, "cfg": {}}


def ledger(base):
    return json.loads((base / "audio" / "segments" / "requests.json").read_text())


# Step 1 scenario: fresh sequential renders accumulate per-voice ids

def test_fresh_render_sends_that_voices_three_prior_ids_and_never_another_voices(
        env, monkeypatch, tmp_path):
    fake = install(monkeypatch, ok("s1"), ok("s2"), ok("m3"), ok("s4"), ok("s5"))
    synth = el.make(CAST, ctx(tmp_path))
    synth("a", SABLE, None, i=1)
    synth("b", SABLE, None, i=2)
    synth("c", MUTE, None, i=3)
    synth("d", SABLE, None, i=4)
    synth("e", SABLE, None, i=5)
    bodies = [c["body"] for c in fake.calls]
    assert "previous_request_ids" not in bodies[0] and "next_request_ids" not in bodies[0]
    assert bodies[1]["previous_request_ids"] == ["s1"]
    assert "previous_request_ids" not in bodies[2]  # the mute's first segment: no mute history
    assert bodies[3]["previous_request_ids"] == ["s1", "s2"]
    assert bodies[4]["previous_request_ids"] == ["s1", "s2", "s4"]  # last element is closest
    assert all("next_request_ids" not in b for b in bodies)
    assert ledger(tmp_path)["3"] == {"voice_id": "VOICE_MUTE", "request_id": "m3"}


def test_more_than_three_prior_ids_keeps_the_three_closest(env, monkeypatch, tmp_path):
    fake = install(monkeypatch, *[ok(f"r{k}") for k in range(1, 6)])
    synth = el.make(CAST, ctx(tmp_path))
    for k in range(1, 6):
        synth("x", SABLE, None, i=k)
    assert fake.calls[4]["body"]["previous_request_ids"] == ["r2", "r3", "r4"]


# Step 1 scenario: a mid-sequence re-take conditions on both neighbors

def test_retake_of_segment_2_sends_previous_and_next_ids_from_disk(env, monkeypatch, tmp_path):
    segs = tmp_path / "audio" / "segments"
    segs.mkdir(parents=True)
    (segs / "requests.json").write_text(json.dumps({
        "1": {"voice_id": "VOICE_SABLE", "request_id": "id1"},
        "2": {"voice_id": "VOICE_SABLE", "request_id": "id2-old"},
        "3": {"voice_id": "VOICE_SABLE", "request_id": "id3"},
        "4": {"voice_id": "VOICE_MUTE", "request_id": "mute4"},
    }))
    fake = install(monkeypatch, ok("id2-new"))
    el.make(CAST, ctx(tmp_path))("b", SABLE, None, i=2)
    body = fake.calls[0]["body"]
    assert body["previous_request_ids"] == ["id1"]
    assert body["next_request_ids"] == ["id3"]
    assert ledger(tmp_path)["2"] == {"voice_id": "VOICE_SABLE", "request_id": "id2-new"}


def test_next_ids_keep_the_three_closest_with_the_closest_first():
    s = el.Stitch({str(k): {"voice_id": "V", "request_id": f"r{k}"} for k in range(1, 7)}, None)
    assert s.next_ids("V", 1) == ["r2", "r3", "r4"]
    assert s.prev_ids("V", 6) == ["r3", "r4", "r5"]
    assert s.prev_ids("V", 1) == [] and s.next_ids("V", 6) == []
    assert s.prev_ids("OTHER", 6) == []


def test_ordering_is_numeric_not_lexical():
    s = el.Stitch({str(k): {"voice_id": "V", "request_id": f"r{k}"} for k in (2, 9, 10, 11)}, None)
    assert s.prev_ids("V", 12) == ["r9", "r10", "r11"]
    assert s.next_ids("V", 1) == ["r2", "r9", "r10"]


# Step 1 scenario: a corrupt ledger never stops a render

def test_invalid_json_ledger_loads_empty_and_render_succeeds(env, monkeypatch, tmp_path):
    segs = tmp_path / "audio" / "segments"
    segs.mkdir(parents=True)
    (segs / "requests.json").write_text('{"1": {"voice_id": "VOICE_SAB')  # truncated
    stitch = el.Stitch.load(str(tmp_path))
    assert stitch.prev_ids("VOICE_SABLE", 2) == []
    fake = install(monkeypatch, ok("fresh"))
    out = el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=2)
    assert len(out) == SR
    assert "previous_request_ids" not in fake.calls[0]["body"]
    assert ledger(tmp_path) == {"2": {"voice_id": "VOICE_SABLE", "request_id": "fresh"}}


def test_wrong_shape_ledger_entries_are_ignored(tmp_path):
    segs = tmp_path / "audio" / "segments"
    segs.mkdir(parents=True)
    (segs / "requests.json").write_text(json.dumps({
        "1": {"voice_id": "V", "request_id": "good"}, "x": {"voice_id": "V", "request_id": "bad"},
        "2": "junk", "3": {"voice_id": "V"}}))
    assert el.Stitch.load(str(tmp_path)).prev_ids("V", 9) == ["good"]
    (segs / "requests.json").write_text("[1, 2]")
    assert el.Stitch.load(str(tmp_path)).prev_ids("V", 9) == []


def test_eleven_v3_seat_sends_no_stitching_ids_but_still_records(env, monkeypatch, tmp_path):
    # spec §Constraints: stitching is unsupported on eleven_v3, so the ids must not be sent
    v3 = {"voice_id": "VOICE_V3", "model": "eleven_v3"}
    fake = install(monkeypatch, ok("v1"), ok("v2"))
    synth = el.make({"v3": v3}, ctx(tmp_path))
    synth("a", v3, None, i=1)
    synth("b", v3, None, i=2)
    assert "previous_request_ids" not in fake.calls[1]["body"]
    assert ledger(tmp_path)["2"] == {"voice_id": "VOICE_V3", "request_id": "v2"}


# what may and may not be recorded

def test_missing_request_id_header_skips_record_and_render_succeeds(env, monkeypatch, tmp_path):
    install(monkeypatch, (200, {}, canned()))
    out = el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=1)
    assert len(out) == SR
    assert not (tmp_path / "audio" / "segments" / "requests.json").exists()


def test_failed_request_is_never_recorded(env, monkeypatch, tmp_path):
    install(monkeypatch, (500, {"request-id": "failed"}, b"boom"))
    with pytest.raises(el.EngineError):
        el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=1)
    install(monkeypatch, (200, {"request-id": "unreadable"}, b"not json"))
    with pytest.raises(el.EngineError):
        el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=1)
    assert not (tmp_path / "audio" / "segments" / "requests.json").exists()


def test_429_retries_record_once_with_the_successful_response_id(env, monkeypatch, tmp_path):
    fake = install(monkeypatch, (429, {"request-id": "throttled"}, b""), ok("good"))
    el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=1)
    assert len(fake.calls) == 2
    assert ledger(tmp_path) == {"1": {"voice_id": "VOICE_SABLE", "request_id": "good"}}


def test_unwritable_ledger_warns_and_still_returns_the_billed_audio(
        env, monkeypatch, tmp_path, capsys):
    (tmp_path / "audio").write_text("a file where the audio directory should be")
    install(monkeypatch, ok("rid"))
    out = el.make(CAST, ctx(tmp_path))("x", SABLE, None, i=1)
    assert len(out) == SR
    assert "could not record" in capsys.readouterr().err


def test_record_leaves_no_temp_files_behind(tmp_path):
    s = el.Stitch.load(str(tmp_path))
    s.record(1, "V", "a")
    s.record(2, "V", "b")
    assert sorted(p.name for p in (tmp_path / "audio" / "segments").iterdir()) == ["requests.json"]
    assert el.Stitch.load(str(tmp_path)).prev_ids("V", 3) == ["a", "b"]
