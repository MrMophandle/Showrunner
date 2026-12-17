# The script gate's words-and-runtime line — design

Status: APPROVED by Ryan 2026-12-16 ("write the plan, build it, and merge it locally").

## Intent

At the script gate, Ryan decides whether a drafted script goes on to casting and
synthesis. The one number the page never tells him is how long the episode will
be once the words become audio. Ryan asked (2026-12-16): "a small blurb near
that top that takes the number of words, displays that, and also gives me a
ROUGH estimate of total run time once those words become TTS-itized."

## The calibration (measured 2026-12-16)

The three rendered season-2 episodes give the real ratio of whole-file script
words to mixed-audio seconds:

| Episode | `wc -w script.md` | mixed WAV | s/word |
|---|---|---|---|
| s02e01 | 7,355 | 2685.1 s | 0.365 |
| s02e02 | 4,727 | 1681.5 s | 0.356 |
| s02e03 | 3,434 | 1258.1 s | 0.366 |

The spread is ±1.5%, so one constant — **0.36 seconds per word** — is adequate
for a rough estimate. The count is the WHOLE markdown file, headers and stage
directions included, because the calibration counted them too; the ratio
absorbs that overhead and stays honest while the script template keeps its
shape. Counting only spoken lines would require a parser and a fresh
calibration, and would buy precision the word ROUGH declines.

## Goals

- On the Gate page, when the open gate is `script-gate`, one line above the
  script pane: `7,355 words · ≈44 min of audio` — thousands separator on the
  count, estimate rounded to the nearest minute, in the page's quiet mono
  style.
- The line derives from the text the pane already fetched, so a hand-edit that
  refetches the pane updates the line with it.

## Non-goals

- No estimate at any other gate: outline words do not become audio one-for-one,
  and the canon ledger's words never do.
- No credits/cost estimate — WhatHappened already carries money.
- No server change, no new route, no new fetch.
- No per-voice or per-segment breakdown.

## Approaches considered

1. **Client-side count with a calibrated constant (chosen).** Zero new network,
   updates on edit for free, one constant to retune when pacing drifts.
2. Server-computed stats on the gate view. More moving parts for the same
   number, and the artifact bytes are already on the client.
3. Live rate derived from past episodes' manifests at request time. Self-tuning
   but a new server scan per gate open, for a number Ryan asked to be rough.

## Decided

- `SECONDS_PER_WORD = 0.36` lives in `console/src/pages/Gate.tsx` with a
  comment naming the calibration (s02e01–03 mixed WAVs, measured 2026-12-16)
  so the next cast or pacing change can find and retune it.
- Words = whitespace-split token count of the artifact text (the `wc -w` rule
  the calibration used).
- Minutes = `Math.round(words * 0.36 / 60)`, floored at 1 when any words exist.
  An empty or whitespace-only file reads `0 words` with no estimate, because a
  made-up minimum on an empty script would be a lie.
- The line renders only when the gate's `stepId` is `"script-gate"`, inside the
  markdown pane component, above the rendered markdown.

## Left to the builder

Exact class names and the test fixture's word counts.
