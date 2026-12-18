"""audition.py render (spec 2026-12-13 cast-audition §6.3, plan Task 3).

Every test runs on a copy of the fixture show in a tmp dir. The engine seam (el.make) and the
account transport (el.transport) are replaced, so none touches the network or a real API key;
ffmpeg is captured through a fake subprocess.run."""
import json
import shutil
import subprocess

import numpy as np
import pytest
import soundfile as sf

from conftest import FIXTURES_DIR, load_script
from lib.engines import elevenlabs as el

audition = load_script("audition.py")

SR = 24000


@pytest.fixture
def show(tmp_path, monkeypatch):
    shutil.copytree(FIXTURES_DIR / "audition", tmp_path, dirs_exist_ok=True)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key-not-real")
    return tmp_path


def script_md(show) -> str:
    return (show / "Episodes" / "s09e01" / "script.md").read_text(encoding="utf-8")


def test_parse_voice_ref_url_and_bare_id():
    assert audition.parse_voice_ref("abc123XYZ") == "abc123XYZ"
    url = "https://elevenlabs.io/app/voice-library?voiceId=abc123XYZ&search=gruff"
    assert audition.parse_voice_ref(url) == "abc123XYZ"
    assert audition.parse_voice_ref("https://elevenlabs.io/app/voice-lab/share/9f/abc123XYZ") == "abc123XYZ"


def test_extract_lines_finds_quoted_spans_for_named_speaker(show):
    lines = audition.extract_lines(script_md(show), "Ilvaren", 3)
    assert lines == [
        "Thank you,",
        "The manifest said forty-four when it was set, and I will not sign for a number nobody checked.",
        "I already did,",
    ]
    assert "The manifest said forty-four when it was set, and I will not sign for a number nobody checked." in lines
    assert "Thank you," in lines
    assert "Forty-four," not in lines            # Sable's line
    assert "Then check it yourself." not in lines  # Sable's line, name outside the quote is Sable
    # n longest, in script order
    assert audition.extract_lines(script_md(show), "Ilvaren", 1) == [
        "The manifest said forty-four when it was set, and I will not sign for a number nobody checked."]


def test_extract_lines_empty_for_unnamed_character(show):
    assert audition.extract_lines(script_md(show), "Cricket", 3) == []


def test_render_refuses_with_no_lines_and_no_text(show, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("el.make must not be called when there is nothing to render")
    monkeypatch.setattr(el, "make", boom)
    with pytest.raises(SystemExit) as exc:
        audition.main(["render", "--character", "cricket", "--voice", "v1", "--show-root", str(show)])
    assert "no lines" in str(exc.value)


def test_render_applies_fx_and_writes_log(show, monkeypatch):
    made = {}

    def fake_make(cast, ctx):
        made["cast"], made["ctx"] = cast, ctx

        def synth(text, c, delivery, seed=0, i=0, visible_text=None):
            return np.full(SR // 4, 0.1)
        return synth
    monkeypatch.setattr(el, "make", fake_make)

    calls = []

    def fake_transport(url, body, headers, method=None):
        calls.append((method or ("POST" if body is not None else "GET"), url, body))
        return 200, {}, b"{}"          # the voice is already in the account
    monkeypatch.setattr(el, "transport", fake_transport)

    ffmpeg = []

    def fake_run(cmd, **kw):
        ffmpeg.append(cmd)
        shutil.copy(cmd[cmd.index("-i") + 1], cmd[-1])
        return subprocess.CompletedProcess(cmd, 0)
    monkeypatch.setattr(audition.subprocess, "run", fake_run)

    audition.main(["render", "--character", "ilvaren", "--voice", "vox1", "--fx", "highpass=f=300",
                   "--lines", "2", "--show-root", str(show)])

    assert made["cast"] == {"ilvaren": {"voice_id": "vox1", "model": el.DEFAULT_MODEL}}
    assert made["ctx"]["sr"] == SR and made["ctx"]["cfg"]["showName"] == "Harbor Lights"
    assert len(ffmpeg) == 1
    assert ffmpeg[0][:5] == ["ffmpeg", "-y", "-loglevel", "error", "-i"]
    assert ffmpeg[0][ffmpeg[0].index("-af") + 1] == "highpass=f=300"
    assert [c[0] for c in calls] == ["GET"]

    casting = show / "Production" / "casting" / "ilvaren"
    wav = casting / "vox1-take1.wav"
    assert wav.exists() and sf.info(str(wav)).samplerate == SR
    assert not [p for p in casting.iterdir() if p.name.startswith(".scratch")]

    log = json.loads((casting / "audition-log.json").read_text())
    (entry,) = log["auditions"]
    assert set(entry) == {"voice_id", "name", "public_owner_id", "added", "date", "lines", "fx",
                          "model", "verdict", }
    assert entry["voice_id"] == "vox1" and entry["added"] is False and entry["verdict"] is None
    assert entry["fx"] == "highpass=f=300" and len(entry["lines"]) == 2
    assert entry["model"] == el.DEFAULT_MODEL  # no --model given: the engine default, recorded

    # a second run numbers its take and appends to the log
    audition.main(["render", "--character", "ilvaren", "--voice", "vox1", "--show-root", str(show)])
    assert (casting / "vox1-take2.wav").exists()
    assert len(json.loads((casting / "audition-log.json").read_text())["auditions"]) == 2
    assert len(ffmpeg) == 1  # no fx on the second run


def test_render_model_override_reaches_synth_and_log(show, monkeypatch):
    made = {}
    synth_calls = []

    def fake_make(cast, ctx):
        made["cast"] = cast

        def synth(text, c, delivery, seed=0, i=0, visible_text=None):
            synth_calls.append(c)
            return np.full(SR // 4, 0.1)
        return synth
    monkeypatch.setattr(el, "make", fake_make)
    monkeypatch.setattr(el, "transport", lambda *a, **k: (200, {}, b"{}"))

    audition.main(["render", "--character", "ilvaren", "--voice", "vox1",
                   "--model", "eleven_multilingual_v2", "--lines", "2", "--show-root", str(show)])

    assert made["cast"] == {"ilvaren": {"voice_id": "vox1", "model": "eleven_multilingual_v2"}}
    assert all(c.get("model") == "eleven_multilingual_v2" for c in synth_calls)
    casting = show / "Production" / "casting" / "ilvaren"
    (entry,) = json.loads((casting / "audition-log.json").read_text())["auditions"]
    assert entry["model"] == "eleven_multilingual_v2"


def test_ensure_voice_adds_from_shortlist_owner(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key-not-real")
    calls = []

    def fake_transport(url, body, headers, method=None):
        calls.append((method or ("POST" if body is not None else "GET"), url, body))
        if body is None:
            return 404, {}, b'{"detail": "not found"}'
        return 200, {}, b'{"voice_id": "vox1"}'
    monkeypatch.setattr(el, "transport", fake_transport)

    log = {"name": "Gruff Man"}
    audition.ensure_voice("vox1", "owner9", log)
    assert calls[1][0:2] == ("POST", "https://api.elevenlabs.io/v1/voices/add/owner9/vox1")
    assert calls[1][2] == {"new_name": "Gruff Man"}
    assert log["added"] is True and "vox1" in log["slots_note"]

    with pytest.raises(SystemExit) as exc:
        audition.ensure_voice("vox1", None, {})
    assert "public_owner_id" in str(exc.value)


def test_ensure_voice_treats_400_voice_not_found_as_absent(monkeypatch):
    # The live API answers 400 with code "voice_not_found" — not 404 — when a library
    # voice is not yet in the workspace (observed 2026-12-18 on GET /v1/voices/<id>).
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key-not-real")
    calls = []
    lookup_body = (b'{"detail":{"type":"not_found","code":"voice_not_found",'
                   b'"message":"A voice with ID \'vox1\' was not found.","status":"voice_not_found"}}')

    def fake_transport(url, body, headers, method=None):
        calls.append((method or ("POST" if body is not None else "GET"), url, body))
        if body is None:
            return 400, {}, lookup_body
        return 200, {}, b'{"voice_id": "vox1"}'
    monkeypatch.setattr(el, "transport", fake_transport)

    log = {"name": "Warm Clear"}
    audition.ensure_voice("vox1", "owner9", log)
    assert calls[1][0:2] == ("POST", "https://api.elevenlabs.io/v1/voices/add/owner9/vox1")
    assert log["added"] is True


def test_ensure_voice_still_fails_on_other_400s(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key-not-real")
    monkeypatch.setattr(el, "transport",
                        lambda *a, **k: (400, {}, b'{"detail":{"code":"invalid_api_key"}}'))
    with pytest.raises(SystemExit) as exc:
        audition.ensure_voice("vox1", "owner9", {})
    assert "voice lookup" in str(exc.value)


def _shortlisted_show(show, monkeypatch, add_body):
    def fake_transport(url, body, headers, method=None):
        if body is None:
            return 404, {}, b'{"detail": "not found"}'
        return 200, {}, add_body
    monkeypatch.setattr(el, "transport", fake_transport)
    casting = show / "Production" / "casting" / "ilvaren"
    casting.mkdir(parents=True)
    (casting / "shortlist.json").write_text(json.dumps({"voices": [
        {"voice_id": "vox1", "public_owner_id": "owner9", "name": "Gruff Man"}]}))
    return casting


def test_add_is_logged_even_when_synth_then_fails(show, monkeypatch):
    def fake_make(cast, ctx):
        def synth(*a, **k):
            raise el.EngineError("elevenlabs returned HTTP 500; not re-sent")
        return synth
    monkeypatch.setattr(el, "make", fake_make)
    casting = _shortlisted_show(show, monkeypatch, b'{"voice_id": "vox1"}')

    with pytest.raises(SystemExit) as exc:
        audition.main(["render", "--character", "ilvaren", "--show-root", str(show)])
    assert "HTTP 500; not re-sent" in str(exc.value)

    (entry,) = json.loads((casting / "audition-log.json").read_text())["auditions"]
    assert entry["added"] is True and entry["voice_id"] == "vox1" and entry["verdict"] is None
    assert not list(casting.glob("*.wav"))


def test_add_returning_a_different_id_is_logged_and_refused(show, monkeypatch):
    monkeypatch.setattr(el, "make", lambda cast, ctx: (lambda *a, **k: np.zeros(10)))
    casting = _shortlisted_show(show, monkeypatch, b'{"voice_id": "account-id-2"}')

    with pytest.raises(SystemExit) as exc:
        audition.main(["render", "--character", "ilvaren", "--show-root", str(show)])

    assert "account-id-2" in str(exc.value) and "vox1" in str(exc.value)
    (entry,) = json.loads((casting / "audition-log.json").read_text())["auditions"]
    assert entry["added"] is True


def test_render_names_a_shortlist_entry_without_voice_id(show):
    casting = show / "Production" / "casting" / "ilvaren"
    casting.mkdir(parents=True)
    (casting / "shortlist.json").write_text(json.dumps({"voices": [
        {"voice_id": "vox1"}, {"name": "No Id"}]}))
    with pytest.raises(SystemExit) as exc:
        audition.main(["render", "--character", "ilvaren", "--show-root", str(show)])
    assert "shortlist.json" in str(exc.value) and "voices[1]" in str(exc.value)
