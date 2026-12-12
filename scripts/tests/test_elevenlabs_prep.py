"""ElevenLabs per-model text prep (spec 2026-12-12 decision 5): pure functions, no network."""
from lib.engines import elevenlabs as el


def test_v4_delivery_prepends_tag():
    assert el.prepare_text("Hold the line.", "coldly", "eleven_v4") == "[coldly] Hold the line."


def test_v4_unmapped_delivery_uses_bracketed_phrase():
    # any delivery word not in DELIVERY_TAGS is still a legal v4 tag: bracket it verbatim
    assert el.prepare_text("x", "with dry contempt", "eleven_v4") == "[with dry contempt] x"


def test_multilingual_never_gets_brackets():
    out = el.prepare_text("x", "coldly", "eleven_multilingual_v2")
    assert "[" not in out and "]" not in out


def test_v4_never_gets_ssml():
    assert "<break" not in el.prepare_text("a — b", "quiet", "eleven_v4")


def test_no_delivery_passes_text_verbatim():
    assert el.prepare_text("a — b... c", None, "eleven_v4") == "a — b... c"
