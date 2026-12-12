# /// script
# dependencies = ["kokoro-onnx", "soundfile", "numpy", "mlx-audio"]
# ///
"""tts-generate: tts-script.json -> per-segment WAVs + manifest.
Two engines, selected by the manifest's top-level "engine" field:
  - "qwen3" (the show's engine, ruled 2026-07-15): every cast entry carries a
    locked reference WAV + its transcript ("ref", "ref_text") plus a per-character
    base acting direction ("direction"); segments may override with "delivery".
    Synthesis = in-context cloning from the reference + the direction instruct.
  - absent or "kokoro": legacy path (ep98/ep99 manifests), voice+speed presets.
Implements Canon/voice-registry.md mixing convention #1 (trim) at synth time.
Idempotent: skips segments whose output file already exists (delete to re-render)."""
import json, os, subprocess, sys, tempfile
import numpy as np
import soundfile as sf

from lib import engines
from lib import showconfig as sc

def trim(a: np.ndarray, sr: int, pad_s: float = 0.03) -> np.ndarray:
    idx = np.where(np.abs(a) > 0.01)[0]  # ~-40 dBFS
    if not len(idx):
        return a
    pad = int(sr * pad_s)
    return a[max(0, idx[0] - pad):min(len(a), idx[-1] + pad)]

PEAK_CEILING = 10 ** (-1 / 20)  # -1 dBFS


def apply_gain(a: np.ndarray, cast_entry: dict) -> np.ndarray:
    """Per-voice loudness trim: the cast entry's optional gain_db (written by calibrate).
    A missing key returns the array unchanged, not a near-1 multiply.

    Spec decision 7 says the gain is peak-limited: when the gained take's absolute peak exceeds
    -1 dBFS, the whole array is scaled down so its peak sits at -1 dBFS (final review I5). This is
    a plain normalisation, not a compressor, so a +20 dB seat on a hot take cannot clip the int16
    WAV and a quiet take is left exactly as the gain made it."""
    if "gain_db" not in cast_entry:
        return a
    out = a * 10 ** (float(cast_entry["gain_db"]) / 20)
    peak = float(np.max(np.abs(out))) if out.size else 0.0
    if peak > PEAK_CEILING:
        out = out * (PEAK_CEILING / peak)
    return out

def main() -> None:
    # The engine runs this with the show root as the working directory; --show-root <path> is for
    # an operator running it from somewhere else. Everything below is show-relative from there.
    root = os.path.abspath(sc.show_root(sys.argv))
    cfg = sc.load(root)
    os.chdir(root)
    sr = int(sc.value(cfg, "audio", "sampleRate"))
    prod = sc.production_dir(cfg)
    ep = sys.argv[1] if len(sys.argv) > 1 else ""
    if not ep:
        sys.exit("tts-generate: episode id missing (usage: tts-generate.py <episode> [--show-root <path>])")
    base = f"{prod}/{ep}"
    with open(f"{base}/tts-script.json") as f:
        doc = json.load(f)
    cast, segs = doc["cast"], doc["segments"]
    engine = doc.get("engine", "kokoro")
    outdir = f"{base}/audio/segments"
    os.makedirs(outdir, exist_ok=True)

    synth = engines.make_synth(engine, cast, {"base": base, "sr": sr, "cfg": cfg})
    print(f"engine: {engine}")
    manifest = []
    for pos, seg in enumerate(segs, 1):
        i, spk = seg["i"], seg["speaker"]
        if spk not in cast:
            sys.exit(f"tts-generate: segment {i} speaker '{spk}' not in cast")
        c = cast[spk]
        out = f"{outdir}/{i:04d}.wav"
        if not os.path.exists(out):
            # Interruption support: for cutoff segments, the engine synthesizes the fuller
            # sentence (tts_text_full) so prosody stays mid-flight, then slices the audio
            # where the visible text ends. A dash-terminated text rendered alone gets a
            # false end-of-sentence cadence.
            cutoff = bool(seg.get("cutoff")) and seg.get("tts_text_full")
            arr = synth(seg["tts_text_full"] if cutoff else seg["text"], c, seg.get("delivery"),
                        seed=int(seg.get("seed", i * 7919 + 13)), i=i,
                        visible_text=seg["text"] if cutoff else None)
            fx = seg.get("fx_override") or c.get("fx")
            if fx:
                with tempfile.TemporaryDirectory() as td:
                    sf.write(f"{td}/a.wav", arr, sr)
                    subprocess.run(
                        ["ffmpeg", "-y", "-loglevel", "error", "-i", f"{td}/a.wav", "-af", fx, f"{td}/b.wav"],
                        check=True,
                    )
                    arr, _ = sf.read(f"{td}/b.wav")
                    arr = np.asarray(arr, dtype=np.float64)
            # Gain lands after the fx chain (calibration measures through it), before trim.
            arr = apply_gain(arr, c)
            # ElevenLabs renders carry no breath/room padding, so a 30 ms pad clips soft onsets.
            arr = trim(arr, sr, pad_s=0.10 if engine == "elevenlabs" else 0.03)
            sf.write(out, arr, sr)
        dur = sf.info(out).duration
        manifest.append({"i": i, "speaker": spk, "duration_s": round(dur, 3),
                         "gap_before": seg.get("gap_before", 0.3),
                         **({"title_card_before": True} if seg.get("title_card_before") else {})})
        print(f"[{i}/{len(segs)}] {spk} {dur:.1f}s")
        # One unit per segment, skipped-because-rendered included: the bar measures the episode,
        # not the work this run happened to do.
        sc.progress(pos, len(segs), "segments")

    with open(f"{base}/audio/manifest.json", "w") as f:
        json.dump({"episode": ep, "sr": sr, "segments": manifest}, f, indent=1)
    total = sum(m["duration_s"] + m["gap_before"] for m in manifest)
    print(f"DONE {len(manifest)} segments, ~{total/60:.1f} min of audio")

if __name__ == "__main__":
    try:
        main()
    except (sc.ShowConfigError, engines.EngineError, FileNotFoundError) as err:
        sys.exit(f"tts-generate: {err}")
