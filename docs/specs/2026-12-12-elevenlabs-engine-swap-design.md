# ElevenLabs engine swap — design

Date: 2026-12-12. Status: draft, awaiting Ryan's approval.
Companion record: the final cast and its carried decisions live in `~/tts-bakeoff/CASTING.md` (the casting board, closed 2026-12-12).

## Intent and why

Dead Light's TTS engine moves from local Qwen3 MLX to the ElevenLabs API. Ryan ruled this on 2026-12-12 after a four-engine bake-off (`~/tts-bakeoff/README.md`): "Eleven wins hands down." The driving problem: Ryan was spending "half my time troubleshooting the audio generation" on Qwen3 artifacts — stutters on em-dash and comparative sentence shapes (e.g. s02e03 segment 68). The bake-off showed ElevenLabs at +6% duration vs Qwen3's baseline with none of the artifact class; Drama 3 lost on pacing (+50%); Hume was moot (vendor retired its TTS API 2026-11-13).

## Decisions already made (Ryan's rulings, 2026-12-12)

1. **Full recast, 19 of 19 seats, all ElevenLabs library voices, no clones.** The voice_id per seat, the rejected candidates, and per-seat notes are in `~/tts-bakeoff/CASTING.md`. Implementation copies those ids into `Canon/cast.json`.
2. **The-mute pins model `eleven_multilingual_v2`** (eleven_v4 flattens the voice's Bulgarian accent). Every other seat uses `eleven_v4`. Therefore cast.json's voice block gains an optional `model` field; absent means the show default.
3. **Approach C — the engine seam** (picked over A: in-script branch, and B: sibling script; see Approaches below).
4. **Segment-level generation stays.** Ryan asked whether ElevenLabs should end the chunk-and-reassemble design; the answer (accepted 2026-12-12) is no — per-speaker fx stems, the-mute's model pin, retake economics, and the WAV-on-disk take lock all require isolated per-segment clips. What changes is the quality of the seams (stitching, below) and the death of Qwen-era trim surgery.
5. **Markup text prep is a first-class pipeline step** (Ryan's explicit instruction): pauses and delivery render per model dialect. `eleven_v4`/`v3` seats: square-bracket audio tags plus punctuation, no SSML. The `eleven_multilingual_v2` seat: `<break time="Ns"/>` SSML, no audio tags.
6. **A show pronunciation dictionary is a first-class asset**: invented names (Ilvaren, Veleth, Elyth, Delrey, …) get phoneme entries (IPA/CMU) applied to v4/v3 seats and alias respellings for the multilingual_v2 seat (which skips phoneme entries).
7. **Per-voice loudness calibration**: library voices audition between -17.5 and -36.8 LUFS integrated. The pipeline measures each voice once and applies a static per-voice gain (true-peak limited) so no voice rides louder than another (Ryan: "i don't want one voice louder than any other"). The final mix still normalizes to `showrunner.json` `audio.loudness` (i=-14, tp=-1.5).
8. **Merge waits for s02e03 to close its audio gate.** A rejection round during the swap would otherwise produce a mixed-engine episode.
9. The old narrator's `speed: 1.12` compensation retires with the old voice. The filing-clerk's `direction` line in cast.json gets rewritten to match the approved calm male voice (Ryan reconceived the character 2026-12-12).
10. **Creator tier, lossless 24 kHz** (ruled 2026-12-12): the show renders `wav_24000` — the exact format Ryan judged in the bake-off. The previously planned 24000 → 44100 sample-rate flip is dropped; `audio.sampleRate` stays 24000. (Lossless 44.1 kHz needs Pro at $99/mo; Creator's 44.1 kHz is MP3-only, which would make every take lock lossy.)
11. **QC re-renders run with a per-episode credit cap** (ruled 2026-12-12): pace-qc and truncation-qc keep their automatic delete-and-re-render rounds on elevenlabs episodes, bounded by a configurable per-episode cap, every re-render logged with its credit cost, stopping at the cap with a report.
12. **Only season 2 re-renders on ElevenLabs** (ruled 2026-12-12): season 1 episodes keep their rendered Qwen3 audio as-is. The cast's voices change at the season break — accepted. The manifest conversion and the dialogue-personality sweep's free window apply to season 2's episodes only.

## Goals

- `tts-generate.py` renders an episode with ElevenLabs voices end to end, driven by cast.json/tts-script.json fields, with the same idempotent skip-if-exists behavior it has today (`scripts/tts-generate.py:95`).
- Takes remain locked by WAV-on-disk; a re-take re-renders one segment for that segment's credits.
- Segment seams are prosodically continuous (request stitching) and a mid-sequence re-take conditions on both neighbors.
- No Qwen3 code is deleted: the engine seam keeps `qwen3` and legacy `kokoro` working for any show or episode whose manifest still names them.

## Non-goals

- **The dialogue-personality gate is a separate project** (ruled 2026-12-12: it proposes rewrites in the character's register for Ryan's approval). It gets its own brainstorm and design doc. The only coupling is sequencing: its one-time sweep of season 2 should run before this swap's season-2 re-render (decision 12), so accepted rewrites ride the re-render for free. Season 1 is outside the sweep's free window — its audio is not re-rendering.
- **No ElevenLabs Text-to-Dialogue endpoint.** Rejected on hard limits: 2,000 characters per request, 10 unique voices per request (the cast has 19), one model per request (breaks the-mute's pin), and one mixed output blob (no per-speaker fx stems).
- No voice cloning, no voice design. Library ids only.
- No change to the gate system, the manifest schema consumers (`build-timeline.py`, mixing), or the qc scripts' segment-WAV contract.

## Anti-goals (failure even if it works)

- A pipeline that silently re-spends credits: any code path that re-issues a paid generation call as a "retry" without an explicit decision is a defect. Rate-limit (HTTP 429) handling must wait-and-reissue the *same* unfulfilled request only when the API confirms the prior call did not bill.
- A worker that can only render when this Claude session is alive (the session MCP is not an engine dependency; the worker speaks REST with its own key).
- The API key in the repo, in show config, or in any committed file.

## Constraints

- ElevenLabs Starter tier today: 40,000 credits/month ≈ 4 clean episode renders (episode ≈ 9,000 credits at ~0.5 credits/char). A go-back that reopens an audio gate re-spends a full render. **Creator tier ($22/mo, 100k credits) is the ruled precondition (decision 10) — Ryan's dashboard action, setup step 1.** The season-2 re-render (3 episodes ≈ 27k credits) fits a Creator month alongside new work.
- Library-voice slot behavior is verified free via MCP (`voice_slots_used` stayed 0 across many library picks) but **unverified over REST**. The build's first step verifies it with one cheap REST call before the pipeline depends on 19 library voices; the pessimistic case (1 slot each, 10–30 slots per tier) would force tier or design changes.
- `ELEVENLABS_API_KEY` enters via the console worker's launch environment only.
- Request stitching is unsupported on `eleven_v3` and "not supported by every model" generally; the seam treats it as best-effort per model.
- Show sample rate stays 24000 (`showrunner.json` `audio.sampleRate`); the engine module requests `wav_24000` output (decision 10).

## Approaches considered

- **A — engine branch inside tts-generate.py**: a third `if engine ==` arm in `make_synth`. Cheapest, but the file accretes HTTP, stitching state, and text-prep logic alongside MLX code, and the per-model markup step has no clean home.
- **B — sibling script** (`tts-generate-eleven.py`): isolates the new code but forks the orchestration (skip-if-exists, cutoff slicing, fx, manifest, progress) into two copies that drift.
- **C — engine seam (picked)**: `tts-generate.py` keeps all orchestration and delegates "text + cast entry → raw audio" to an engine module selected by the manifest's `engine` field. `make_synth` (`scripts/tts-generate.py:29`) already has this shape — C moves the engine bodies to `scripts/lib/engines/` (qwen3, kokoro, elevenlabs) and keeps the closure contract. The bake-off library (`~/tts-bakeoff/bakeoff_lib.py`) proved the seam renders real episode segments.

## The design

### Data flow

`Canon/cast.json` (per seat: `voice_id`, optional `model`, `direction`, `fx`, retired: `ref`/`ref_text`/`speed`/`temperature`) → the upstream script step assembles the episode's `tts-script.json` cast block → `tts-generate.py` reads `engine` from the manifest and builds the ElevenLabs synth. `cast-audit.py` learns the new required fields (voice_id present; model, when present, is a known model id; ref fields no longer required when engine is elevenlabs).

### The elevenlabs engine module

- One REST call per segment (official Python SDK or `requests` — builder's call; the inline-deps header at `scripts/tts-generate.py:1` gains the dependency) to text-to-speech convert-with-timestamps, `voice_id` and `model_id` from the cast entry, output format `wav_24000`.
- **Stitching**: the module records each segment's `request-id` response header, keyed by segment index, in `audio/segments/requests.json`. A fresh render passes up to 3 `previous_request_ids`; a re-take of segment N also passes `next_request_ids` (N+1…) so the new clip sits naturally between its neighbors. Stitching ids are advisory: absent (older renders, unsupported model) the call proceeds without them.
- **Same-speaker merge**: consecutive segments by one speaker with no `gap_before` beyond the default, no fx boundary, and no `title_card_before` render as one request; the module splits the returned audio back into per-segment WAVs at the word-timestamp boundary between the source texts. Billing is per character, so the merge is cost-neutral and removes seams. (Left to builder: whether to land this in v1 or as a follow-up; the split must be exact or it corrupts the take lock.)
- **Cutoff segments** (`scripts/tts-generate.py:99-111`): keep the render-full-slice-short design, but slice at the word timestamp where the visible text ends instead of the character-ratio estimate. Timestamps come free in convert-with-timestamps.
- **Seed**: the REST `seed` parameter receives the segment's pinned seed (`seg.get("seed", i*7919+13)` convention unchanged); pace-qc's re-roll-by-bumping-seed survives verbatim, with the caveat recorded in pace-qc docs that ElevenLabs determinism is best-effort — the WAV on disk remains the take lock.
- **Errors**: 429 waits and re-sends per the API's retry guidance (the request did not bill); any 4xx/5xx after billing surfaces loudly and stops — never silent re-spend. The console already renders tts-generate script_lines (see `console/test/fixtures/seed-show.mjs:360-363`, which anticipated exactly this log shape).

### Text prep (first-class step inside the module, per seat's model)

- Pause markup: `gap_before` stays pipeline-level silence (no markup). In-line pauses authored in the text (dashes, ellipses) pass through for v4 seats; for the multilingual_v2 seat the prep may emit `<break>` tags. Authored pause range limits in `showrunner.json` (`audio.authoredPauseRangeSeconds`) bound any generated break duration.
- Delivery: Qwen3's `instruct` (per-seat `direction`, per-segment `delivery`) has no v4 equivalent parameter; the prep maps delivery words onto leading audio tags (`[coldly]`, `[whispers]`, …) for v4/v3 seats and strips them for multilingual_v2. The mapping table is small, explicit, and lives with the module. (Left to builder: initial table; it will grow by ear.)
- Pronunciation: the module attaches the show pronunciation dictionary (up to 3 locators per request). A one-time setup script creates/updates the dictionary from a committed source file (`Canon/pronunciation.json`: word → IPA/CMU + alias fallback) and records the dictionary id/version in show config. Phoneme entries apply on v4/v3 seats; the multilingual_v2 seat relies on alias entries.

### Loudness calibration

A one-time calibration script renders each cast voice's `direction`-neutral sample (or reuses the audition takes already on disk), measures integrated LUFS via ffmpeg loudnorm, and writes a per-seat `gain_db` into cast.json. **The anchor is `audio.voiceDesignLoudnessI` (-16 in `showrunner.json:29`) — the config's existing per-voice loudness concept, and the single source of truth** (builder's call, 2026-12-12: the casting board's "-14.5 LUFS" note was a measurement of the finished s02e03 mix, not a target; the mix step normalizes each episode to `audio.loudness` i=-14 as it always has). **Seats with fx chains (remo, cricket, vrask) are measured through their chains** (builder's call: this is how Ryan auditioned and approved them, and it absorbs the chains' baked-in volume terms — `volume=5dB` at `cast.json:344`, `volume=3dB` at `cast.json:473` — instead of stacking gain on gain). The engine module applies `gain_db` after fx, before trim/write.

### QC scripts

All three audio QC scripts hard-gate on `engine == "qwen3"` today and silently no-op otherwise (`scripts/pace-qc.py:57`, `scripts/truncation-qc.py:162`, `scripts/breath-qc.py:121`). Rulings:

- **breath-qc stays qwen3-only** (builder's call, 2026-12-12): it exists for Qwen3 breath artifacts, spends no credits but rewrites locked take WAVs in place, and would fight the breaths that request stitching deliberately produces.
- **pace-qc and truncation-qc run with a per-episode credit cap** (decision 11): their automatic delete-and-re-render rounds open to elevenlabs episodes, bounded by a configurable per-episode cap (default proposed at ~1,000 credits; builder sets the config key), every re-render logged with its credit cost, stopping at the cap with a report of what remains unfixed.

### Trim

The Qwen-era trim (`scripts/tts-generate.py:22`, cutting below ~-40 dBFS) demotes to a light safety pass for the elevenlabs engine — clips arrive clean; aggressive trimming risks clipping breath that stitching deliberately produced. Qwen3/kokoro paths keep today's trim.

### Season-2 manifest migration

Decision 12 scopes the re-render to season 2; its episodes' `tts-script.json` manifests are qwen3-shaped (ref/ref_text cast blocks, `engine: "qwen3"`). A migration tool converts them **in place, preserving segments, text, seeds, and gap/fx fields** — swapping only the cast block (voice_id, model, direction, fx, gain_db from Canon/cast.json) and the `engine` field — so no script gate reopens and nothing replays under the 2026-12-10 go-back ruling (mechanism is the builder's call, 2026-12-12; Ryan ruled the scope). Existing segment WAVs for a migrated episode are stale by definition; the tool clears `audio/segments/` so the idempotent renderer regenerates them, and says so loudly before it does.

### One-time setup (ordered)

Calibration renders through each seat's `voice_id`, so it must follow the recast; before the recast no seat has a `voice_id` and `elevenlabs-setup.py calibrate` refuses to run (final review I2, 2026-12-12).

1. Ryan upgrades the account to Creator (his dashboard action; decision 10).
2. `elevenlabs-setup.py verify`: REST slot-behavior baseline (one cheap call; record `voice_slots_used`).
3. `elevenlabs-setup.py dictionary`: pronunciation dictionary created from `Canon/pronunciation.json`, after Ryan reviews the DRAFT rules in that file.
4. `elevenlabs-setup.py recast`: cast.json rewritten — 19 voice_ids from the casting board, the-mute's `model` pin, filing-clerk's direction rewrite, ref/ref_text/speed/temperature retired — and the index's `audio.engine` flipped to `"elevenlabs"` (a stale qwen `audio.model` is dropped).
5. `elevenlabs-setup.py verify` again: confirm `voice_slots_used` still matches step 2 and credits remain before the first paid render.
6. `elevenlabs-setup.py calibrate`: loudness calibration writes per-seat `gain_db`.
7. `elevenlabs-setup.py verify` again: confirm `voice_slots_used` is unchanged from step 2.
8. `migrate-manifest.py` once per season-2 episode: each manifest carries `engine: "elevenlabs"`; new episode manifests carry it from the start. `audio.sampleRate` stays 24000 (decision 10).
9. Re-render season 2.

### What's left to the builder

- SDK vs plain requests; module/file layout under `scripts/lib/`.
- The delivery-word → audio-tag mapping table's initial contents.
- Same-speaker merge in v1 or follow-up (the split-at-timestamp correctness bar is high).
- Whether `requests.json` (stitching ids) lives beside the segment WAVs or inside the manifest.
- Retry/backoff specifics for 429 within the never-double-bill rule.
- How cast-audit distinguishes engine-specific required fields.

## Sequencing

1. This doc approved → implementation plan (superpowers:writing-plans).
2. The dialogue-personality gate brainstorm runs as its own project; its season-2 sweep lands before step 4.
3. Build on a branch; merge only after s02e03 closes its audio gate.
4. Season-2 re-render under ElevenLabs (after the sweep's rewrites are approved). Season 1 keeps its Qwen3 audio (decision 12).
