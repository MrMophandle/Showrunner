"""elevenlabs-setup (spec 2026-12-12 §setup, plan Task 9): verify, dictionary, calibrate, recast.

Every test runs against a fixture show in a tmp dir with a method-aware fake for
elevenlabs.transport, so none touches the network, a real cast index, or an API key. The loudness
measurement and the fx pass are stubbed because they shell out to ffmpeg."""
import base64
import json
import shutil

import numpy as np
import pytest

from conftest import FIXTURES_DIR, load_script
from lib.engines import elevenlabs as el

setup = load_script("elevenlabs-setup.py")

SR = 24000


def pcm_body() -> bytes:
    pcm = np.full(SR // 2, 1000, dtype=np.int16).tobytes()
    return json.dumps({"audio_base64": base64.b64encode(pcm).decode(),
                       "alignment": {"character_end_times_seconds": []}}).encode()


class FakeTransport:
    """Method-aware fake: routes by (method, url suffix) and records every call."""

    def __init__(self, routes):
        self.routes = routes  # {(method, url-substring): (status, headers, body)}
        self.calls = []

    def __call__(self, url, body, headers, method=None):
        method = method or ("POST" if body is not None else "GET")
        self.calls.append({"method": method, "url": url, "body": body, "headers": headers})
        for (m, frag), resp in self.routes.items():
            if m == method and frag in url:
                return resp
        raise AssertionError(f"unexpected {method} {url}")


OLD_DIRECTION_CLERK = "A brisk human woman in her thirties."


def voice(direction="A voice.", **extra):
    return {"ref": "Production/voice-refs/x.wav", "ref_text": "hello", "direction": direction,
            "speed": 1.0, "temperature": 0.7, "status": "LOCKED", **extra}


@pytest.fixture
def show(tmp_path, monkeypatch):
    shutil.copy(FIXTURES_DIR / "showrunner.json", tmp_path / "showrunner.json")
    (tmp_path / "Canon").mkdir()
    index = {"cast": {
        "sable": {"name": "Sable", "voice": voice("Low drawl.", registers={"calm": "Soft."},
                                                  note="filed")},
        "remo": {"name": "Remo", "voice": voice("Flat monotone.", fx="highpass=f=300")},
        "filing-clerk": {"name": "Filing Clerk", "voice": voice(OLD_DIRECTION_CLERK, fx=None)},
        "the-mute": {"name": "The Mute", "voice": voice("Dry.", gain_db=-1.0)},
        "iss-kar": {"name": "Iss-Kar", "voice": None},
    }}
    (tmp_path / "Canon" / "cast.json").write_text(json.dumps(index))
    mapping = {
        "_note": "DRAFT meta key, not a seat",
        "sable": {"name": "Kelli", "voice_id": "ID_SABLE"},
        "remo": {"name": "Wayne", "voice_id": "ID_REMO"},
        "filing-clerk": {"name": "Richie", "voice_id": "ID_CLERK", "direction": "A calm clerk."},
        "the-mute": {"name": "Matthew", "voice_id": "ID_MUTE", "model": "eleven_multilingual_v2"},
    }
    (tmp_path / "Canon" / "recast.json").write_text(json.dumps(mapping))
    monkeypatch.setenv("ELEVENLABS_API_KEY", "dummy-test-key")
    return tmp_path


def read_index(root):
    return json.loads((root / "Canon" / "cast.json").read_text())["cast"]


def run(root, *args):
    return setup.main(list(args) + ["--show-root", str(root)])


# ---- recast ---------------------------------------------------------------------------------

def test_recast_rewrites_blocks_and_drops_retired_keys(show):
    run(show, "recast", "--mapping", "Canon/recast.json")
    cast = read_index(show)
    sable = cast["sable"]["voice"]
    assert sable == {"voice_id": "ID_SABLE", "direction": "Low drawl.", "status": "LOCKED",
                     "registers": {"calm": "Soft."}, "note": "filed"}
    for seat in ("sable", "remo", "filing-clerk", "the-mute"):
        for dead in ("ref", "ref_text", "speed", "temperature"):
            assert dead not in cast[seat]["voice"]
        assert cast[seat]["voice"]["status"] == "LOCKED"
    assert cast["remo"]["voice"]["fx"] == "highpass=f=300"
    assert cast["the-mute"]["voice"]["model"] == "eleven_multilingual_v2"
    assert cast["the-mute"]["voice"]["gain_db"] == -1.0  # carried over
    assert "model" not in cast["sable"]["voice"]
    assert cast["sable"]["name"] == "Sable"
    assert cast["iss-kar"]["voice"] is None  # seats outside the mapping are untouched


def test_recast_direction_override_and_null_fx_kept(show):
    run(show, "recast", "--mapping", "Canon/recast.json")
    clerk = read_index(show)["filing-clerk"]["voice"]
    assert clerk["direction"] == "A calm clerk."
    assert clerk["voice_id"] == "ID_CLERK"
    assert clerk["fx"] is None  # keys recast does not own survive verbatim


def test_recast_dry_run_writes_nothing_and_prints_summary(show, capsys):
    before = (show / "Canon" / "cast.json").read_text()
    run(show, "recast", "--mapping", "Canon/recast.json", "--dry-run")
    assert (show / "Canon" / "cast.json").read_text() == before
    out = capsys.readouterr().out
    assert "sable" in out and "ID_SABLE" in out


def _with_qwen_audio(root):
    doc = json.loads((root / "Canon" / "cast.json").read_text())
    doc["audio"] = {"engine": "qwen3", "model": "Qwen3-TTS-12Hz-1.7B-Base", "sampleRate": 24000}
    (root / "Canon" / "cast.json").write_text(json.dumps(doc))


def test_recast_flips_audio_engine_and_drops_stale_qwen_model(show, capsys):
    # Final review I1: nothing else sets the cast index's engine, so recast must.
    _with_qwen_audio(show)
    run(show, "recast", "--mapping", "Canon/recast.json")
    audio = json.loads((show / "Canon" / "cast.json").read_text())["audio"]
    assert audio == {"engine": "elevenlabs", "sampleRate": 24000}  # other audio keys survive
    out = capsys.readouterr().out
    assert "audio.engine: qwen3 -> elevenlabs" in out
    assert "audio.model Qwen3-TTS-12Hz-1.7B-Base removed" in out


def test_recast_dry_run_shows_engine_flip_without_writing(show, capsys):
    _with_qwen_audio(show)
    before = (show / "Canon" / "cast.json").read_text()
    run(show, "recast", "--mapping", "Canon/recast.json", "--dry-run")
    assert (show / "Canon" / "cast.json").read_text() == before
    assert "audio.engine: qwen3 -> elevenlabs" in capsys.readouterr().out


def test_recast_unknown_seat_fails_before_writing(show):
    m = json.loads((show / "Canon" / "recast.json").read_text())
    m["nobody"] = {"name": "X", "voice_id": "ID_X"}
    (show / "Canon" / "recast.json").write_text(json.dumps(m))
    before = (show / "Canon" / "cast.json").read_text()
    with pytest.raises(SystemExit):
        run(show, "recast", "--mapping", "Canon/recast.json")
    assert (show / "Canon" / "cast.json").read_text() == before


# ---- dictionary -----------------------------------------------------------------------------

def test_dictionary_posts_rules_verbatim_without_note_and_records_ids(show, monkeypatch):
    rules = {"_note": "DRAFT", "name": "dead-light",
             "rules": [{"string_to_replace": "Opha", "type": "alias", "alias": "OH-fah"}]}
    (show / "Canon" / "pronunciation.json").write_text(json.dumps(rules))
    fake = FakeTransport({("POST", "/v1/pronunciation-dictionaries/add-from-rules"):
                          (200, {}, json.dumps({"id": "DICT1", "version_id": "VER1"}).encode())})
    monkeypatch.setattr(el, "transport", fake)
    run(show, "dictionary", "--rules", "Canon/pronunciation.json")
    assert len(fake.calls) == 1
    assert fake.calls[0]["body"] == {"name": "dead-light", "rules": rules["rules"]}
    assert fake.calls[0]["headers"]["xi-api-key"] == "dummy-test-key"
    cfg = json.loads((show / "showrunner.json").read_text())
    assert cfg["audio"]["elevenlabs"]["pronunciationDictionary"] == {"id": "DICT1",
                                                                      "version_id": "VER1"}
    assert cfg["audio"]["sampleRate"] == 24000  # the rest of the config survives


def test_dictionary_http_error_writes_nothing(show, monkeypatch):
    (show / "Canon" / "pronunciation.json").write_text(json.dumps({"rules": []}))
    before = (show / "showrunner.json").read_text()
    monkeypatch.setattr(el, "transport", FakeTransport(
        {("POST", "add-from-rules"): (422, {}, b'{"detail":"bad"}')}))
    with pytest.raises(SystemExit):
        run(show, "dictionary", "--rules", "Canon/pronunciation.json")
    assert (show / "showrunner.json").read_text() == before


# ---- verify ---------------------------------------------------------------------------------

def test_verify_gets_subscription_and_prints_slots(show, monkeypatch, capsys):
    body = {"tier": "creator", "character_count": 1000, "character_limit": 100000,
            "voice_slots_used": 3, "voice_limit": 30}
    fake = FakeTransport({("GET", "/v1/user/subscription"): (200, {}, json.dumps(body).encode())})
    monkeypatch.setattr(el, "transport", fake)
    run(show, "verify")
    assert fake.calls[0]["method"] == "GET" and fake.calls[0]["body"] is None
    out = capsys.readouterr().out
    assert "creator" in out and "99000" in out and "voice_slots_used: 3" in out


# ---- calibrate ------------------------------------------------------------------------------

@pytest.fixture
def calib(show, monkeypatch):
    run(show, "recast", "--mapping", "Canon/recast.json")
    idx = read_index(show)
    del idx["the-mute"]["voice"]["gain_db"]  # fresh calibration state
    doc = {"cast": idx}
    (show / "Canon" / "cast.json").write_text(json.dumps(doc))
    fake = FakeTransport({("POST", "/v1/text-to-speech/"): (200, {"request-id": "r1"}, pcm_body())})
    monkeypatch.setattr(el, "transport", fake)
    fx_seen = []
    monkeypatch.setattr(setup, "apply_fx", lambda src, fx, dst: fx_seen.append(fx) or shutil.copy(src, dst))
    monkeypatch.setattr(setup, "measure_lufs", lambda path: -20.04)
    return show, fake, fx_seen


def test_calibrate_writes_gain_db_for_each_voiced_seat(calib):
    show, fake, fx_seen = calib
    run(show, "calibrate")
    cast = read_index(show)
    for seat in ("sable", "remo", "filing-clerk", "the-mute"):
        assert cast[seat]["voice"]["gain_db"] == 4.0  # round(-16 - -20.04, 1)
    assert len(fake.calls) == 4  # one render per seat, no more
    assert cast["iss-kar"]["voice"] is None
    assert fx_seen == ["highpass=f=300"]  # only remo carries an fx chain
    bodies = {c["url"].split("/text-to-speech/")[1].split("/")[0]: c["body"] for c in fake.calls}
    assert bodies["ID_MUTE"]["model_id"] == "eleven_multilingual_v2"
    assert bodies["ID_SABLE"]["text"] == setup.CALIBRATION_TEXT


def test_calibration_sentence_is_the_briefs_exact_text():
    # The brief calls it "160-char"; the quoted sentence is 156 characters, and the quoted text binds.
    assert setup.CALIBRATION_TEXT == (
        "The manifest said forty-four souls, and the manifest was correct when it was set. "
        "What the lane took after that, nobody wrote down, and nobody read it back.")


def test_calibrate_before_recast_exits_nonzero_and_names_recast(show, monkeypatch):
    # Final review I2: before recast no block has a voice_id; this used to render nothing and
    # exit 0, which reads as a finished calibration.
    fake = FakeTransport({})
    monkeypatch.setattr(el, "transport", fake)
    before = (show / "Canon" / "cast.json").read_text()
    with pytest.raises(SystemExit) as err:
        run(show, "calibrate")
    assert err.value.code not in (0, None)
    assert "recast" in str(err.value)
    assert fake.calls == []
    assert (show / "Canon" / "cast.json").read_text() == before


def test_calibrate_refuses_second_run_without_force(calib, capsys):
    show, fake, _ = calib
    run(show, "calibrate")
    spent = len(fake.calls)
    with pytest.raises(SystemExit) as err:
        run(show, "calibrate")
    assert "--force" in str(err.value)
    assert len(fake.calls) == spent  # nothing was rendered, so nothing was billed


def test_calibrate_force_rerenders(calib):
    show, fake, _ = calib
    run(show, "calibrate")
    run(show, "calibrate", "--force")
    assert len(fake.calls) == 8


def test_calibrate_seat_flag_limits_scope_and_custom_text(calib):
    show, fake, _ = calib
    run(show, "calibrate", "--seat", "sable", "--text", "Short.")
    assert len(fake.calls) == 1 and fake.calls[0]["body"]["text"] == "Short."
    cast = read_index(show)
    assert "gain_db" in cast["sable"]["voice"] and "gain_db" not in cast["remo"]["voice"]


def test_calibrate_persists_each_seat_before_the_next(calib, monkeypatch):
    show, fake, _ = calib
    state = {"n": 0}

    def measure(path):
        state["n"] += 1
        if state["n"] == 3:
            raise RuntimeError("ffmpeg died")
        return -20.0
    monkeypatch.setattr(setup, "measure_lufs", measure)
    with pytest.raises(RuntimeError):
        run(show, "calibrate")
    gained = [s for s, e in read_index(show).items()
              if isinstance(e.get("voice"), dict) and "gain_db" in e["voice"]]
    assert len(gained) == 2  # the paid-for results of seats 1 and 2 survive the crash


def test_measure_lufs_parses_loudnorm_summary(monkeypatch):
    stderr = "x\nInput Integrated:    -23.4 LUFS\nInput True Peak:  -3.0 dBTP\n"

    class R:
        returncode = 0
    R.stderr = stderr
    monkeypatch.setattr(setup.subprocess, "run", lambda *a, **k: R)
    assert setup.measure_lufs("a.wav") == -23.4


# ---- recast completeness --------------------------------------------------------------------

def test_recast_refuses_voiced_seat_missing_from_mapping(show, capsys):
    m = json.loads((show / "Canon" / "recast.json").read_text())
    del m["remo"]
    (show / "Canon" / "recast.json").write_text(json.dumps(m))
    before = (show / "Canon" / "cast.json").read_text()
    with pytest.raises(SystemExit) as err:
        run(show, "recast", "--mapping", "Canon/recast.json")
    assert "voiced seats not in mapping: remo" in str(err.value)
    assert (show / "Canon" / "cast.json").read_text() == before


def test_recast_allow_partial_warns_and_proceeds(show, capsys):
    m = json.loads((show / "Canon" / "recast.json").read_text())
    del m["remo"]
    (show / "Canon" / "recast.json").write_text(json.dumps(m))
    run(show, "recast", "--mapping", "Canon/recast.json", "--allow-partial")
    assert "voiced seats not in mapping: remo" in capsys.readouterr().err
    cast = read_index(show)
    assert cast["sable"]["voice"]["voice_id"] == "ID_SABLE"
    assert cast["remo"]["voice"]["ref"]  # left as it was
