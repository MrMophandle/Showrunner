"""The TTS engine seam (spec 2026-12-12 §Approaches): one place that maps a manifest's "engine"
field to a synthesizer, so tts-generate.py never names an engine and a new engine is one module.

Every engine module exposes make(cast, ctx) -> synth, where ctx = {"base": episode dir, "sr": show
sample rate, "cfg": the loaded showrunner config} and synth(text, c, delivery, seed=0, i=0,
visible_text=None) returns a float64 array at the show sample rate. Cutoff (interruption) handling
lives inside each engine: when visible_text is given, the engine renders `text` (the full sentence,
so prosody stays mid-flight) and returns the audio cut where visible_text ends. Engines that cannot
see timing use ratio_slice, the character-ratio estimate moved here from tts-generate.py.

Faults raise EngineError; tts-generate.py turns one into a one-line exit. Heavy imports (mlx_audio,
kokoro_onnx) stay inside each module's make() so this package imports under pytest without them.
"""
from __future__ import annotations

import numpy as np


class EngineError(Exception):
    """An engine fault the operator can act on: a missing reference, an unknown engine, no module."""


def ratio_slice(arr: np.ndarray, visible_text: str, full_text: str, sr: int) -> np.ndarray:
    """Cut arr where visible_text ends within full_text, estimated by character ratio, then fade
    the last 20 ms to zero. A dash-terminated text rendered alone gets a false end-of-sentence
    cadence, which is why the full sentence is synthesized and sliced instead."""
    visible = visible_text.rstrip('—-–" ').strip()
    ratio = min(0.97, (len(visible) / max(1, len(full_text))) * 1.05)
    n = max(int(sr * 0.2), int(len(arr) * ratio))
    arr = arr[:n]
    fade = min(int(sr * 0.02), len(arr))
    arr[-fade:] = arr[-fade:] * np.linspace(1.0, 0.0, fade)
    return arr


def make_synth(engine: str, cast: dict, ctx: dict):
    """Return the synth callable for `engine`; "kokoro" or an absent engine is the legacy path."""
    if engine == "qwen3":
        from . import qwen3
        return qwen3.make(cast, ctx)
    if engine == "elevenlabs":
        try:
            from . import elevenlabs
        except ImportError as err:
            raise EngineError(f"engine 'elevenlabs' is unavailable: {err}") from err
        return elevenlabs.make(cast, ctx)
    if engine in ("kokoro", None):
        from . import kokoro
        return kokoro.make(cast, ctx)
    raise EngineError(f"unknown engine '{engine}'")
