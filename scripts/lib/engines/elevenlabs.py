"""The elevenlabs engine (ruled 2026-12-12): REST text-to-speech with timestamps, one request per
segment, keyed by each cast entry's "voice_id" and optional per-seat "model".

Text prep is per-model because the models disagree on markup: eleven_v4 and eleven_v3 take
square-bracket audio tags and no SSML, while eleven_multilingual_v2 takes SSML breaks and no audio
tags. prepare_text is pure.

Billing safety (spec anti-goals): every 200 is a billed generation, so a request is re-sent only
on HTTP 429, which the API does not bill. Any other status, a billed 200 whose body cannot be
read, or a network fault raises EngineError and is never re-sent.
"""
from __future__ import annotations

import base64
import binascii
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import numpy as np

from . import EngineError, ratio_slice

API = "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps?output_format=pcm_24000"
OUTPUT_SR = 24000  # the sample rate of the pcm_24000 output format in API
DEFAULT_MODEL = "eleven_v4"
MAX_ATTEMPTS = 5  # total sends of one request, counting the first; only 429s use the rest
TIMEOUT_S = 300

AUDIO_TAG_MODELS = ("eleven_v4", "eleven_v3")
STITCH_IDS = 3  # the API's limit on previous_request_ids and on next_request_ids
NO_STITCH_MODELS = ("eleven_v3",)  # spec §Constraints: stitching is unsupported on eleven_v3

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
    so the delivery is dropped and the authored punctuation carries the pacing. A blank or
    whitespace-only delivery counts as no delivery, so it never becomes an empty "[]" tag.
    """
    if not (delivery and delivery.strip()) or model not in AUDIO_TAG_MODELS:
        return text
    tag = DELIVERY_TAGS.get(delivery.strip().lower(), f"[{delivery.strip()}]")
    return f"{tag} {text}"


def transport(url: str, body: dict | None, headers: dict,
              method: str | None = None) -> tuple[int, dict, bytes]:
    """Send one request and return (status, lowercased response headers, body bytes).

    The method defaults to POST when body is given (sent as JSON) and GET when body is None;
    the synth path passes three arguments and so always POSTs. An HTTP error status is returned,
    not raised, so the caller alone decides about re-sending. A network fault raises EngineError:
    the request may have reached the API and billed, so it is never re-sent automatically. Tests
    replace this function; they never reach the network.
    """
    if method is None:
        method = "POST" if body is not None else "GET"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, {k.lower(): v for k, v in (err.headers or {}).items()}, err.read()
    except OSError as err:  # URLError, timeouts, connection resets
        raise EngineError(f"elevenlabs request failed in transit ({err}); not re-sent, because "
                          "the request may already have billed") from err


def _retry_delay(headers: dict, attempt: int) -> float:
    """Seconds to wait after the attempt-th 429: the retry-after header, else 5 s per attempt."""
    try:
        delay = float(headers.get("retry-after"))
    except (TypeError, ValueError):
        return 5.0 * attempt
    return delay if math.isfinite(delay) and delay >= 0 else 5.0 * attempt


def _post(url: str, body: dict, headers: dict) -> tuple[bytes, dict]:
    """Send one generation request; re-send it only while the API answers 429 (unbilled).
    Return the 200's (body, lowercased headers)."""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        status, resp_headers, resp_body = transport(url, body, headers)
        if status == 200:
            return resp_body, resp_headers
        if status != 429:
            excerpt = resp_body[:200].decode("utf-8", errors="replace")
            raise EngineError(f"elevenlabs returned HTTP {status}; not re-sent: {excerpt}")
        if attempt < MAX_ATTEMPTS:
            time.sleep(_retry_delay(resp_headers, attempt))
    raise EngineError(f"elevenlabs returned HTTP 429 (rate limited) on all {MAX_ATTEMPTS} "
                      "attempts; nothing was billed")


def _decode(resp_body: bytes) -> tuple[np.ndarray, list]:
    """Return (float64 audio in [-1, 1), character end times) from a billed 200 response."""
    try:
        payload = json.loads(resp_body)
        pcm = base64.b64decode(payload["audio_base64"], validate=True)
        arr = np.frombuffer(pcm, dtype=np.int16).astype(np.float64) / 32768.0
    except (ValueError, KeyError, TypeError, binascii.Error) as err:
        raise EngineError(f"elevenlabs returned HTTP 200 (billed) but the body was unreadable "
                          f"({err}); not re-sent: {resp_body[:200]!r}") from err
    if arr.size == 0:
        # An empty take would be written as a zero-length WAV and locked (final review M1).
        raise EngineError("elevenlabs returned HTTP 200 (billed) but the audio was empty "
                          "(no samples decoded); not re-sent")
    alignment = payload.get("alignment")
    ends = alignment.get("character_end_times_seconds") if isinstance(alignment, dict) else None
    return arr, ends if isinstance(ends, list) else []


class Stitch:
    """The per-episode request-id ledger behind request stitching (spec §Data flow).

    The ledger maps segment index (a JSON string key) to the voice and request id of that
    segment's latest successful render, and lives at {base}/audio/segments/requests.json.
    Stitching is advisory: an unreadable ledger loads empty, so a render never fails on it.
    """

    def __init__(self, entries: dict[int, dict], path: str | None):
        self.entries = entries
        self.path = path

    @classmethod
    def load(cls, base: str) -> "Stitch":
        path = os.path.join(base, "audio", "segments", "requests.json")
        try:
            with open(path, encoding="utf-8") as f:
                raw = json.load(f)
        except (OSError, ValueError):
            raw = {}
        return cls(raw if isinstance(raw, dict) else {}, path)

    def _voice_ids(self, voice_id: str) -> list[tuple[int, str]]:
        """(index, request id) for every well-formed entry of voice_id, in numeric index order."""
        out = []
        for key, entry in self.entries.items():
            try:
                idx = int(key)
            except (TypeError, ValueError):
                continue
            if (isinstance(entry, dict) and entry.get("voice_id") == voice_id
                    and isinstance(entry.get("request_id"), str)):
                out.append((idx, entry["request_id"]))
        return sorted(out)

    def prev_ids(self, voice_id: str, i: int) -> list[str]:
        """Up to 3 earlier ids of voice_id, oldest first, so the last element is the closest."""
        return [rid for idx, rid in self._voice_ids(voice_id) if idx < i][-STITCH_IDS:]

    def next_ids(self, voice_id: str, i: int) -> list[str]:
        """Up to 3 later ids of voice_id, closest first."""
        return [rid for idx, rid in self._voice_ids(voice_id) if idx > i][:STITCH_IDS]

    def record(self, i: int, voice_id: str, request_id: str) -> None:
        """Store segment i's request id and persist the whole ledger by write-then-rename, so a
        crash mid-write leaves the previous requests.json intact rather than truncated."""
        self.entries[str(i)] = {"voice_id": voice_id, "request_id": request_id}
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = f"{self.path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.entries, f, indent=2)
        os.replace(tmp, self.path)


def _cut(arr: np.ndarray, ends: list, visible_text: str, prepared: str, full_text: str,
         sr: int) -> np.ndarray:
    """Cut arr where visible_text ends. Use the API's character timing when visible_text is a
    prefix of the text actually sent; otherwise (a prepended delivery tag, an edited line, no
    alignment) fall back to the character-ratio estimate."""
    visible = visible_text.rstrip('—-–" ')
    if visible and prepared.startswith(visible) and len(ends) >= len(visible):
        try:
            n = min(len(arr), int(float(ends[len(visible) - 1]) * sr))
        except (TypeError, ValueError, OverflowError):
            n = 0
        if n > 0:
            arr = arr[:n]
            fade = min(int(sr * 0.02), len(arr))
            arr[-fade:] = arr[-fade:] * np.linspace(1.0, 0.0, fade)
            return arr
    return ratio_slice(arr, visible_text, full_text, sr)


def make(cast: dict, ctx: dict):
    # fail before any request: no key or no voice id means nothing can render
    key = os.environ.get("ELEVENLABS_API_KEY")
    if not key:
        raise EngineError("ELEVENLABS_API_KEY is not set in the environment")
    for spk, c in cast.items():
        if not c.get("voice_id"):
            raise EngineError(f"elevenlabs cast entry '{spk}' missing voice_id")

    sr = ctx["sr"]
    if sr != OUTPUT_SR:
        raise EngineError(f"audio.sampleRate is {sr}, but the elevenlabs engine renders at a "
                          f"fixed {OUTPUT_SR} (pcm_{OUTPUT_SR}); set audio.sampleRate to "
                          f"{OUTPUT_SR}")
    el_cfg = ((ctx.get("cfg") or {}).get("audio") or {}).get("elevenlabs") or {}
    dictionary = el_cfg.get("pronunciationDictionary")
    locators = None
    if dictionary:
        if not dictionary.get("id") or not dictionary.get("version_id"):
            raise EngineError("audio.elevenlabs.pronunciationDictionary needs both id and "
                              "version_id")
        locators = [{"pronunciation_dictionary_id": dictionary["id"],
                     "version_id": dictionary["version_id"]}]
    headers = {"xi-api-key": key, "content-type": "application/json",
               "accept": "application/json"}
    stitch = Stitch.load(ctx["base"])

    def synth(text: str, c: dict, delivery: str | None, seed: int = 0, i: int = 0,
              visible_text: str | None = None) -> np.ndarray:
        model = c.get("model") or DEFAULT_MODEL
        voice_id = c["voice_id"]
        prepared = prepare_text(text, delivery, model)
        body = {"text": prepared, "model_id": model, "seed": seed}
        if locators:
            body["pronunciation_dictionary_locators"] = locators
        if model not in NO_STITCH_MODELS:
            prev_ids, next_ids = stitch.prev_ids(voice_id, i), stitch.next_ids(voice_id, i)
            if prev_ids:
                body["previous_request_ids"] = prev_ids
            if next_ids:
                body["next_request_ids"] = next_ids
        url = API.format(voice_id=urllib.parse.quote(voice_id, safe=""))
        resp_body, resp_headers = _post(url, body, headers)
        arr, ends = _decode(resp_body)
        request_id = resp_headers.get("request-id")
        if request_id:
            try:
                stitch.record(i, voice_id, request_id)
            except OSError as err:  # the audio is billed and good; losing the id costs only a seam
                print(f"warning: could not record elevenlabs request id for segment {i}: {err}",
                      file=sys.stderr)
        if visible_text is None:
            return arr
        return _cut(arr, ends, visible_text, prepared, text, sr)
    return synth
