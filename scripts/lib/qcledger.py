"""Per-episode credit ledger for QC auto-re-renders on the elevenlabs engine.

qwen3 re-rolls are free (local model); elevenlabs re-rolls bill credits per character. pace-qc
and truncation-qc both ask `spend` before they delete a take, and both write the same file,
`{base}/audio/qc-credits.json`, so the cap bounds their combined spend for one episode.
"""
from __future__ import annotations

import json
import os
import sys


def _path(base: str) -> str:
    return f"{base}/audio/qc-credits.json"


def _load(base: str) -> float:
    """Credits spent so far; a missing or corrupt ledger reads as zero."""
    path = _path(base)
    if not os.path.exists(path):
        return 0.0
    try:
        with open(path, encoding="utf-8") as f:
            return float(json.load(f)["spent"])
    except (OSError, ValueError, KeyError, TypeError):
        # Reset on purpose (a lost ledger must not brick QC), but say so: credits already billed
        # are forgotten, so the cap may under-count.
        print("qcledger: qc-credits.json unreadable; resetting episode QC spend to 0 "
              "(cap may under-count)", file=sys.stderr)
        return 0.0


def spend(base: str, est_credits: float, cap: float) -> bool:
    """Record est_credits against the episode's cap; return False, recording nothing, if the new
    total would exceed it. The file is written by write-then-rename so a crash never leaves
    truncated JSON."""
    total = _load(base) + est_credits
    if total > cap:
        return False
    path = _path(base)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"spent": total}, f)
    os.replace(tmp, path)
    return True


def estimate(text: str) -> float:
    """Estimated credits to re-render one segment: half a credit per character."""
    return 0.5 * len(text)
