"""ElevenLabs text prep. Prep is per-model because the models disagree on markup: eleven_v4 and
eleven_v3 take square-bracket audio tags and no SSML, while eleven_multilingual_v2 takes SSML
breaks and no audio tags. These functions are pure; synthesis lands separately."""

AUDIO_TAG_MODELS = ("eleven_v4", "eleven_v3")

DELIVERY_TAGS: dict[str, str] = {
    "coldly": "[coldly]",
    "whispers": "[whispers]",
    "whispering": "[whispers]",
    "shouts": "[shouts]",
    "quiet": "[quietly]",
    "slow": "[slow]",
    "tired": "[tired]",
    "amused": "[amused]",
}


def prepare_text(text: str, delivery: str | None, model: str) -> str:
    """Return the text to send to `model`, with the delivery direction expressed in its dialect.

    Audio-tag models get the delivery as a leading bracket tag; an unmapped word is bracketed
    verbatim because v4 accepts free-form tags. The multilingual model supports no audio tags,
    so the delivery is dropped and the authored punctuation carries the pacing.
    """
    if not delivery or model not in AUDIO_TAG_MODELS:
        return text
    tag = DELIVERY_TAGS.get(delivery.strip().lower(), f"[{delivery.strip()}]")
    return f"{tag} {text}"
