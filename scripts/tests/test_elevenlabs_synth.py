"""ElevenLabs synth core (spec 2026-12-12 §engine module, plan Task 3). Every test replaces
elevenlabs.transport with a scripted fake and elevenlabs.time.sleep with a recorder, so no test
touches the network, spends credits, or waits. The API key is a dummy set per test."""
import base64
import json

import numpy as np
import pytest

from lib import engines
from lib.engines import elevenlabs as el

SR = 24000
CAST = {"sable": {"voice_id": "VOICE_SABLE"}, "the-mute": {"voice_id": "VOICE_MUTE",
                                                          "model": "eleven_multilingual_v2"}}


def pcm_b64(samples) -> str:
    return base64.b64encode(np.asarray(samples, dtype=np.int16).tobytes()).decode()


def canned(n_samples=SR, end_times=None) -> bytes:
    """A with-timestamps response body: n_samples of silence-ish PCM plus an alignment."""
    return json.dumps({
        "audio_base64": pcm_b64(np.full(n_samples, 1000)),
        "alignment": {"characters": [], "character_start_times_seconds": [],
                      "character_end_times_seconds": end_times or []},
    }).encode()


class FakeTransport:
    """Returns scripted (status, headers, body) tuples in order and records every call."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, url, body, headers):
        self.calls.append({"url": url, "body": body, "headers": headers})
        return self.responses.pop(0)


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "dummy-test-key")
    sleeps = []
    monkeypatch.setattr(el.time, "sleep", sleeps.append)
    return sleeps


def install(monkeypatch, *responses) -> FakeTransport:
    fake = FakeTransport(*responses)
    monkeypatch.setattr(el, "transport", fake)
    return fake


def ctx(cfg=None):
    return {"base": ".", "sr": SR, "cfg": cfg or {}}


# (a) request shape

def test_request_body_carries_text_model_seed_and_dictionary(env, monkeypatch):
    fake = install(monkeypatch, (200, {}, canned()))
    cfg = {"audio": {"elevenlabs": {"pronunciationDictionary": {"id": "DICT", "version_id": "V7"}}}}
    synth = el.make(CAST, ctx(cfg))
    synth("Hold the line.", CAST["sable"], "coldly", seed=42)
    (call,) = fake.calls
    assert call["body"] == {
        "text": "[coldly] Hold the line.",
        "model_id": "eleven_v4",
        "seed": 42,
        "pronunciation_dictionary_locators": [
            {"pronunciation_dictionary_id": "DICT", "version_id": "V7"}],
    }
    assert call["url"] == el.API.format(voice_id="VOICE_SABLE")
    assert call["headers"]["xi-api-key"] == "dummy-test-key"
    assert call["headers"]["content-type"] == "application/json"


def test_cast_model_override_and_no_dictionary_when_unconfigured(env, monkeypatch):
    fake = install(monkeypatch, (200, {}, canned()))
    synth = el.make(CAST, ctx())
    synth("x", CAST["the-mute"], "coldly", seed=3)
    assert fake.calls[0]["body"] == {"text": "x", "model_id": "eleven_multilingual_v2", "seed": 3}


# (b) the key is checked before any network call

def test_missing_api_key_raises_before_any_transport_call(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    fake = install(monkeypatch, (200, {}, canned()))
    with pytest.raises(engines.EngineError, match="ELEVENLABS_API_KEY"):
        el.make(CAST, ctx())
    assert fake.calls == []


def test_empty_api_key_raises(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "")
    with pytest.raises(engines.EngineError):
        el.make(CAST, ctx())


def test_cast_entry_without_voice_id_raises(env):
    with pytest.raises(engines.EngineError, match="narrator"):
        el.make({"narrator": {"voice_id": ""}}, ctx())


def test_show_sample_rate_other_than_24000_raises_before_any_transport_call(env, monkeypatch):
    fake = install(monkeypatch, (200, {}, canned()))
    with pytest.raises(engines.EngineError, match="44100") as err:
        el.make(CAST, {"base": ".", "sr": 44100, "cfg": {}})
    assert "24000" in str(err.value)
    assert fake.calls == []


# (c) billing safety: only 429 is re-sent

def test_429_then_200_sends_exactly_twice_and_honours_retry_after(env, monkeypatch):
    fake = install(monkeypatch, (429, {"retry-after": "2.5"}, b"busy"), (200, {}, canned()))
    out = el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 2 and fake.calls[0]["body"] == fake.calls[1]["body"]
    assert env == [2.5]
    assert len(out) == SR


def test_429_without_retry_after_backs_off_five_seconds_per_attempt(env, monkeypatch):
    fake = install(monkeypatch, (429, {}, b""), (429, {"retry-after": "soon"}, b""),
                   (200, {}, canned()))
    el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 3
    assert env == [5, 10]


def test_five_429s_raise_after_exactly_five_calls(env, monkeypatch):
    fake = install(monkeypatch, *[(429, {}, b"rate limited")] * 6)
    with pytest.raises(engines.EngineError, match="429"):
        el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 5
    assert len(env) == 4  # no pointless sleep after the final attempt


def test_500_raises_after_exactly_one_call_with_status_and_body_excerpt(env, monkeypatch):
    fake = install(monkeypatch, (500, {}, b"E" * 300), (200, {}, canned()))
    with pytest.raises(engines.EngineError) as err:
        el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 1 and env == []
    msg = str(err.value)
    assert "500" in msg and "E" * 200 in msg and "E" * 201 not in msg
    assert "dummy-test-key" not in msg


@pytest.mark.parametrize("status", [400, 401, 422, 503])
def test_other_error_statuses_never_resend(env, monkeypatch, status):
    fake = install(monkeypatch, (status, {}, b"nope"), (200, {}, canned()))
    with pytest.raises(engines.EngineError, match=str(status)):
        el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 1


def test_billed_200_with_unreadable_body_raises_without_resend(env, monkeypatch):
    fake = install(monkeypatch, (200, {}, b"not json"), (200, {}, canned()))
    with pytest.raises(engines.EngineError, match="200"):
        el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 1


def test_billed_200_with_empty_audio_raises_without_resend(env, monkeypatch):
    # Final review M1: an empty take must not be written and locked as a silent segment.
    body = json.dumps({"audio_base64": "", "alignment": None}).encode()
    fake = install(monkeypatch, (200, {}, body), (200, {}, canned()))
    with pytest.raises(engines.EngineError, match="billed.*empty"):
        el.make(CAST, ctx())("x", CAST["sable"], None)
    assert len(fake.calls) == 1


# (d) PCM decode

def test_pcm_decodes_int16_to_float(env, monkeypatch):
    body = json.dumps({"audio_base64": pcm_b64([0, 16384, -32768, 32767]),
                       "alignment": None}).encode()
    install(monkeypatch, (200, {}, body))
    out = el.make(CAST, ctx())("x", CAST["sable"], None)
    assert out.dtype == np.float64
    np.testing.assert_allclose(out, [0.0, 0.5, -1.0, 32767 / 32768])


# (e) cutoff slicing

FULL = "I never said that—"


def test_cutoff_with_prefix_slices_at_alignment_end_time(env, monkeypatch):
    # "I never" is 7 characters; character 7 ends at 0.5 s in the canned alignment
    ends = [0.1 * k for k in range(1, len(FULL) + 1)]
    ends[6] = 0.5
    install(monkeypatch, (200, {}, canned(n_samples=SR * 2, end_times=ends)))
    out = el.make(CAST, ctx())(FULL, CAST["sable"], None, visible_text="I never—")
    assert len(out) == int(0.5 * SR)
    assert out[-1] == 0.0 and out[0] == pytest.approx(1000 / 32768)


def test_cutoff_with_non_prefix_visible_text_falls_back_to_ratio(env, monkeypatch):
    ends = [0.1 * k for k in range(1, len(FULL) + 1)]
    install(monkeypatch, (200, {}, canned(n_samples=SR * 2, end_times=ends)))
    arr = np.full(SR * 2, 1000 / 32768)
    expected = len(engines.ratio_slice(arr, "Something else—", FULL, SR))
    out = el.make(CAST, ctx())(FULL, CAST["sable"], None, visible_text="Something else—")
    assert len(out) == expected


def test_cutoff_with_v4_delivery_tag_falls_back_to_ratio(env, monkeypatch):
    # the tag prepended by prepare_text breaks the prefix match: the designed fallback, not a bug
    ends = [0.05 * k for k in range(1, len("[coldly] ") + len(FULL) + 1)]
    install(monkeypatch, (200, {}, canned(n_samples=SR * 2, end_times=ends)))
    arr = np.full(SR * 2, 1000 / 32768)
    expected = len(engines.ratio_slice(arr, "I never—", FULL, SR))
    out = el.make(CAST, ctx())(FULL, CAST["sable"], "coldly", visible_text="I never—")
    assert len(out) == expected


def test_cutoff_without_alignment_falls_back_to_ratio(env, monkeypatch):
    install(monkeypatch, (200, {}, canned(n_samples=SR * 2, end_times=[])))
    arr = np.full(SR * 2, 1000 / 32768)
    expected = len(engines.ratio_slice(arr, "I never—", FULL, SR))
    out = el.make(CAST, ctx())(FULL, CAST["sable"], None, visible_text="I never—")
    assert len(out) == expected


# carried fix from Task 2's review

def test_whitespace_only_delivery_is_no_delivery():
    assert el.prepare_text("x", "   ", "eleven_v4") == "x"
