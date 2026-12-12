"""Per-voice gain_db and the engine-aware trim pad in tts-generate (spec decisions 7, §Trim)."""

from __future__ import annotations

import numpy as np

from conftest import load_script

tg = load_script("tts-generate.py")

SR = 24000


def test_plus_6_02_db_doubles_amplitude():
    arr = np.array([0.1, -0.2, 0.05])
    out = tg.apply_gain(arr, {"gain_db": 6.02})
    np.testing.assert_allclose(out, arr * 2, rtol=1e-3)


def test_negative_gain_attenuates():
    arr = np.array([0.5, -0.5])
    out = tg.apply_gain(arr, {"gain_db": -6.02})
    np.testing.assert_allclose(out, arr / 2, rtol=1e-3)


def test_absent_gain_db_leaves_array_untouched():
    arr = np.array([0.1, -0.2, 0.05])
    out = tg.apply_gain(arr, {"voice": "x"})
    assert np.array_equal(out, arr)


def test_hot_take_is_peak_limited_to_minus_1_dbfs():
    # Final review I5: +20 dB on a take peaking at 0.5 would reach 5.0 and clip the int16 WAV.
    arr = np.array([0.1, -0.5, 0.25])
    out = tg.apply_gain(arr, {"gain_db": 20.0})
    ceiling = 10 ** (-1 / 20)
    assert np.isclose(np.max(np.abs(out)), ceiling)
    # Scaled as a whole, not clipped: the sample ratios are unchanged.
    np.testing.assert_allclose(out, arr * (ceiling / 0.5))


def test_quiet_take_under_the_ceiling_is_untouched_by_the_limiter():
    arr = np.array([0.01, -0.02, 0.005])
    out = tg.apply_gain(arr, {"gain_db": 6.02})
    np.testing.assert_allclose(out, arr * 10 ** (6.02 / 20))
    assert np.max(np.abs(out)) < 10 ** (-1 / 20)


def _speech_with_silence():
    a = np.zeros(SR * 2)
    a[SR:SR + 2400] = 0.5  # 100 ms of speech starting at 1.0 s
    return a


def test_trim_default_pad_is_30ms():
    out = tg.trim(_speech_with_silence(), SR)
    assert len(out) == 2400 + 2 * int(SR * 0.03) - 1


def test_trim_pad_s_keeps_100ms_around_speech():
    out = tg.trim(_speech_with_silence(), SR, pad_s=0.10)
    pad = int(SR * 0.10)
    assert len(out) == 2400 + 2 * pad - 1
    assert np.count_nonzero(out) == 2400
