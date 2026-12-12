"""The legacy kokoro engine (ep98/ep99 manifests, and any manifest with no "engine" field):
voice and speed presets from a local ONNX model. Kept working unchanged behind the engine seam."""
from __future__ import annotations

import os

import numpy as np

from . import ratio_slice

KOKORO_MODELS = os.path.expanduser("~/Models/kokoro")


def make(cast: dict, ctx: dict):
    from kokoro_onnx import Kokoro
    kokoro = Kokoro(f"{KOKORO_MODELS}/kokoro-v1.0.onnx", f"{KOKORO_MODELS}/voices-v1.0.bin")
    sr = ctx["sr"]

    def synth(text: str, c: dict, delivery: str | None, seed: int = 0, i: int = 0,
              visible_text: str | None = None) -> np.ndarray:
        samples, _ = kokoro.create(text, voice=c["voice"], speed=c["speed"], lang="en-us")
        arr = np.asarray(samples, dtype=np.float64)
        return ratio_slice(arr, visible_text, text, sr) if visible_text is not None else arr
    return synth
