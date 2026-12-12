"""The TTS engine seam (spec 2026-12-12 §Approaches): dispatch, fail-fast, and the cutoff slice.

Hermetic: no model is loaded and no network is touched. The qwen3 cases fail on the cast check,
which runs before the model import, so mlx_audio need not be installed.
"""
import numpy as np
import pytest

from lib import engines


def test_unknown_engine_raises():
    with pytest.raises(engines.EngineError, match="unknown engine 'drama3'"):
        engines.make_synth("drama3", {}, {"base": ".", "sr": 24000, "cfg": {}})


def test_qwen3_missing_ref_fails_fast(tmp_path):
    cast = {"narrator": {"ref": "", "ref_text": ""}}
    with pytest.raises(engines.EngineError, match="narrator"):
        engines.make_synth("qwen3", cast, {"base": str(tmp_path), "sr": 24000, "cfg": {}})


def test_qwen3_missing_ref_file_fails_fast(tmp_path):
    cast = {"narrator": {"ref": str(tmp_path / "gone.wav"), "ref_text": "hello"}}
    with pytest.raises(engines.EngineError, match="reference WAV not found"):
        engines.make_synth("qwen3", cast, {"base": str(tmp_path), "sr": 24000, "cfg": {}})


def test_ratio_slice_matches_legacy():
    # engines.ratio_slice(arr, visible, full, sr) reproduces the legacy tts-generate.py cutoff:
    # n = max(sr*0.2, len(arr) * min(0.97, len(visible)/len(full) * 1.05)); 20 ms fade to zero
    arr = np.ones(24000)
    out = engines.ratio_slice(arr, "a" * 50, "a" * 100, 24000)
    assert len(out) == int(24000 * 0.525)
    assert out[-1] == 0.0


def test_ratio_slice_ignores_trailing_dash_and_quote():
    arr = np.ones(24000)
    out = engines.ratio_slice(arr, "a" * 50 + '— "', "a" * 100, 24000)
    assert len(out) == int(24000 * 0.525)
