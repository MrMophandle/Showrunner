# Voice registry

> **`Production/voice-refs/refs.json` is the source of truth.** That file holds every voice the pipeline can actually speak with — the reference WAV, its transcript, the direction, the speed and the LOCKED marker — and the audio steps read it and never read this file. This file is the prose about it: why a voice sounds the way it does, what was tried and rejected, how a name is pronounced, and anything an author needs that JSON has no room for. A character is castable when `refs.json` carries an entry whose status contains LOCKED, not when it is described here. Audition candidate voices on the console's Casting page and with `scripts/audition.py`; `audition.py file` writes the chosen voice onto the character's seat in `Canon/cast.json`.

## Locked

## Auditioning

## Guest characters
