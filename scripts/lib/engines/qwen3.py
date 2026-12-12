"""The qwen3 engine (the show's engine, ruled 2026-07-15): in-context cloning from each cast
entry's locked reference WAV ("ref", "ref_text") plus the per-character acting direction, run
locally on MLX. The cast check runs before the model loads so a bad cast costs no synth time."""
from __future__ import annotations

import os

import numpy as np

from . import EngineError, ratio_slice

QWEN3_MODEL = "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16"


def make(cast: dict, ctx: dict):
    # fail fast on missing references before burning any synth time
    for spk, c in cast.items():
        if not c.get("ref") or not c.get("ref_text"):
            raise EngineError(f"qwen3 cast entry '{spk}' missing ref/ref_text")
        if not os.path.exists(c["ref"]):
            raise EngineError(f"reference WAV not found: {c['ref']}")

    from mlx_audio.tts.utils import load_model
    import mlx.core as mx
    model = load_model(QWEN3_MODEL)
    sr = ctx["sr"]

    def synth(text: str, c: dict, delivery: str | None, seed: int = 0, i: int = 0,
              visible_text: str | None = None) -> np.ndarray:
        instruct = delivery or c.get("direction")
        kwargs = {"speed": c["speed"]} if c.get("speed") else {}
        # per-character sampling temperature: low = consistent prosody/pace
        # (narration backbone), default 0.9 = expressive variance (dialogue)
        if c.get("temperature") is not None:
            kwargs["temperature"] = c["temperature"]
        # pinned per-segment seed = reproducible takes (same manifest ->
        # identical audio); pace-qc re-rolls by bumping the segment's seed,
        # mirroring the image pipeline's seed convention
        mx.random.seed(seed)
        res = list(model.generate(text=text, ref_audio=c["ref"], ref_text=c["ref_text"],
                                  instruct=instruct, lang_code="english", **kwargs))
        arr = np.concatenate([np.asarray(r.audio, dtype=np.float64) for r in res])
        return ratio_slice(arr, visible_text, text, sr) if visible_text is not None else arr
    return synth
