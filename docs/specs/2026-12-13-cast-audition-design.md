# The Cast Audition Workflow — design

> Status: **APPROVED by Ryan 2026-12-13**, written 2026-12-13 from the conversation of 2026-12-13. Engine repository `Showrunner`; show-side files live in the show instance (`Canon/`, `Production/`, `prompts/`). Every ruling below is Ryan's unless marked as a proposal.

## 0 · What it does (one sentence)

When a new speaking character needs a voice, Ryan browses the ElevenLabs voice library from a new console Casting page (search by plain words, listen to the vendor's free preview clips, shortlist), then in a Claude session the shortlisted voices are rendered on the character's real episode lines through the full production chain (engine, fx, gain), Ryan approves one, and the pick is filed into `Canon/cast.json` as a LOCKED seat — no clone WAVs, no hand-edits, no ElevenLabs webpage.

## 1 · Intent and why

Ryan ruled on 2026-12-12 (engine-swap spec era): new characters must not get clone WAVs — when a new voice is needed, Ryan picks it himself from ElevenLabs preset/library voices. The pipeline's existing casting machinery predates that ruling: the casting gate's picker chooses among locally designed clone-WAV takes in `guest-refs/`, and `design-voice.py` designs Qwen3 clones. Both are dead paths on ElevenLabs. Today the only working flow is ad hoc: a Claude session with the ElevenLabs MCP, Ryan browsing the ElevenLabs webpage, and hand-edits to `Canon/cast.json` — the flow that cast the 19-seat recast of 2026-12-12 (record in `~/tts-bakeoff/CASTING.md`).

Ryan liked that flow's shape and ruled on 2026-12-13 what to keep and what to fix:

- **Ryan does the browsing, not Claude.** He listens to stock previews and hands over a candidate; shortlisting is his.
- **He should not need the ElevenLabs webpage.** The library is searchable by API, every voice carries its description and labels, and every voice carries `preview_url` — the same hosted MP3 the webpage's play button streams, free to play. The browse surface belongs on the console.
- **What he auditions must be what ships.** The audition render goes through the production chain — ElevenLabs engine seam, the seat's ffmpeg fx chain, calibrated gain — not a bare MCP speech call.
- **Future cast members will need effects** over their stock voices (robot effects, flangers, "cheap like Remo"). Ryan describes the effect in plain words; Claude drafts the ffmpeg chain and they iterate by ear.
- **The local ffmpeg fx chain is the only fx system of record** (Ryan-ruled 2026-12-13). ElevenLabs' own `audio_effects` API option (added 2026-10-12: filter presets, distance, reverb, noise beds, pan; free) is never filed into `Canon/cast.json`. At most a stock preset may be sampled during an audition as a comparison. Grounds: presets are not tweakable by plain words, our `pcm_24000` output format rejects the stereo subset (reverb, pan), and three seats (Remo, Cricket, Vrask) already ship bespoke calibrated ffmpeg chains.
- **Language is pinned to English at show level** (Ryan-ruled 2026-12-13). Accents are unrestricted; language is not a per-audition choice.

## 2 · Goals, non-goals, anti-goals

**Goals.**
1. A new speaking character goes from NEEDS_REFS to a LOCKED `Canon/cast.json` seat without Ryan opening the ElevenLabs webpage or hand-editing JSON.
2. Browsing and preview-listening cost zero credits; the only credit spend is rendering real lines on shortlisted voices (~0.26/char measured — a three-line audition take is roughly 40–120 credits) and the one-seat calibration at filing.
3. Audition takes sound exactly like episode renders: same engine seam, markup prep, pronunciation dictionary, fx chain, speed, and gain handling as `tts-generate.py`.
4. An fx chain can be drafted and iterated conversationally before filing, and rides into the seat on approve.
5. Every candidate auditioned is logged per character, so "didn't we already try that voice?" has an answer.

**Non-goals.**
- Re-casting a seat that is already LOCKED. The tooling refuses a LOCKED seat; a deliberate recast is a hand decision (see §6.3's `--force`).
- Replacing the casting gate. It keeps its job as the pre-render manifest checkpoint; only its dead WAV-take picker goes.
- Faces, establishing shots, image work of any kind (spec 2026-11-04 owns those).
- Narrator or existing-seat changes; season 1 is untouched.

**Anti-goals** (failure even if it technically works).
- Any path that creates a voice clone or designs a synthetic voice. Ruled out 2026-12-12.
- An audition that sounds different from the episode render (bare-API renders, un-fx'd takes for an fx'd character).
- A second fx system of record (vendor presets filed in cast.json).
- Claude picking the voice. The workflow parks and waits for Ryan; it never auto-casts.

## 3 · Constraints

- `ELEVENLABS_API_KEY` comes from the process environment only, never written to any file. The console server reads it from its environment (the worker already does, per the engine-swap spec); the browser never sees it. Preview clips are public CDN URLs and need no key.
- Output format for renders is the show's `pcm_24000` (Creator tier, engine-swap spec ruling).
- The park point already exists and does not move: `refs-ready` (`engine/src/pipelines/episode.ts:355`) stops the run after `write-commit` with `NEEDS_REFS` naming each unregistered or voiceless speaker. Because it runs after the script is approved and committed, the character's real lines exist at audition time.
- `Canon/cast.json` is written by tooling, not by hand (standing rule from the index design, 2026-10-31).
- Never a generation-call retry: a failed-after-2xx render is not re-issued automatically.

## 4 · Approaches considered

**A — audition script + guided session, console Casting page as the browse surface (picked by Ryan, 2026-12-13).** A `scripts/audition.py` does the mechanical jobs (render through the production chain, file the seat); the conversational parts (fx drafting, iteration, judgment) stay a Claude session; a new read-mostly console page does library search, free previews, and shortlisting. A lighter sub-variant — the candidate list as a generated local HTML file instead of a console page — was offered and not taken (Ryan asked for the console surface by name).

**B — console casting gate reborn (dropped).** The whole flow as a console gate: paste a link in a form, the worker renders takes, approve files the index. Biggest build (worker render route, full gate UI), and the fx loop fights the medium — "like that but less muffled" is a conversation, not a form.

**C — runbook only (dropped).** Document the recast procedure, repeat it ad hoc. Zero build, but the MCP speech tool cannot run the fx chain or the engine's markup prep, so what Ryan hears is not what ships, and cast.json goes back to hand-edits.

## 5 · The workflow, end to end

**5.1 Park.** An outline names a new speaker; `refs-ready` fires `NEEDS_REFS: <Name>: no entry in Canon/cast.json` (or "no voice"). One copy change: the guard's message gains a pointer to the console Casting page, so the park is a doorway rather than a dead end.

**5.2 Browse (console, zero credits).** The Casting page lists every speaker lacking a LOCKED voice, computed by the same `missingRefs` probe the Board uses, with the episode they debut in and a link to the script. Ryan types plain words into a search box; the console server queries the ElevenLabs shared-voice library with his words plus the show's English pin, and renders one row per candidate: name, description, labels (accent, age, gender, use case), and a play button streaming the voice's own hosted `preview_url` clip. Ryan toggles the promising ones into a shortlist; saving writes `Production/casting/<slug>/shortlist.json`. **The shortlist write is new work, not reuse** (builder check, 2026-12-13): today's casting picks are written into `tts-script.json` by `applyCastingPicks` under an open gate, and the editor's fenced write is gate-scoped to the two per-episode trees — so this is a new route with a new fence over `Production/casting/`, a third served tree, patterned on the existing fences but costed as its own build.

**5.3 Audition (Claude session, small credits).** In a session, `audition.py render` takes each shortlisted voice (or a voice id / pasted library URL Ryan supplies directly) and renders the character's real lines from the approved episode script through the full production chain. Takes land in `Production/casting/<slug>/` where Ryan plays them — and the Casting page lists them with players too, so all listening stays on one surface (**proposal**: reuse the gate page's audio pane). For an effect, Ryan describes the sound in plain words ("robot over comms", "cheap like Remo but less muffled"); Claude drafts an ffmpeg `-af` chain, renders A/B takes with `--fx`, and they iterate by ear. Every render appends to `Production/casting/<slug>/audition-log.json`: voice id, voice name, date, lines used, fx tried, and a verdict slot — the per-character analog of the recast's `CASTING.md`.

**5.4 File (one command).** On Ryan's approve, `audition.py file` writes the seat into `Canon/cast.json` — `voice_id`, `direction`, `fx` (when one was drafted), optional `model` override, `status: LOCKED`, `debut` — after validation, then runs the existing single-seat calibration (`elevenlabs-setup.py calibrate --seat <slug>`) so the new voice gets its `gain_db` and enters the show's loudness map (**proposal**: calibration runs automatically at filing, with `--no-calibrate` to defer, because an uncalibrated seat renders at the wrong loudness and the cost is one short render). `refs-ready` passes on the next poll and the run resumes.

## 6 · The pieces

**6.1 Show config.** One new key, `audio.castingLanguage`, default `"en"` (**proposal**: name and default; Dead Light's ruling is English-only, and an engine default of `"en"` makes the pin opt-out rather than opt-in). Read by the console's library-search route and by any search `audition.py` grows. Accent, age, gender stay free-text search terms, never pinned.

**6.2 The console Casting page.** Route `/shows/:show/casting`, a rail entry beside the bible. Three sections per the workflow: who needs a voice (from `missingRefs`), library search with preview players, and the character's shortlist plus rendered takes. Server side: one search route proxying `GET /v1/shared-voices` (key from env, language pin applied, page size capped), and one fenced write for `shortlist.json` under `Production/casting/`. The page never writes `Canon/cast.json`.

**6.3 `scripts/audition.py`.** Two subcommands.
- `render --character <slug> --voice <id-or-url> [--episode <id>] [--text <file>] [--fx "<chain>"] [--model <id>] [--takes N]`: resolves a pasted library URL to a voice id; pulls the character's lines from the episode script (defaulting to the parked episode that names them; `--text` overrides for custom material); renders through the engine seam with markup prep, the pronunciation dictionary, the fx chain (`--fx` overrides the seat draft), speed, and gain (none yet for an unfiled voice — the take is un-gained, which is fine for judging timbre); writes WAVs and appends the audition log, recording the model each take used. `--model` renders on that model instead of the engine default, so a seat that will be filed with `file --model` is judged on the sound that will ship (added 2026-12-14; without it, a model-overridden seat shipped a sound never auditioned). If rendering a library voice requires adding it to the account first, the script does the add and logs it (slot behavior: §7).
- `file --character <slug> --voice <id> --direction "<text>" [--fx "<chain>"] [--model <id>] [--no-calibrate] [--keep-voices] [--force]`: validates (slug resolves against the outline cast line; seat not already LOCKED unless `--force`; JSON shape), writes the seat, sets `debut`, runs the single-seat calibrate. `--force` exists for a deliberate recast and prints what it is overwriting.

Four resolutions from the builder check of 2026-12-13 (**each my call unless marked otherwise** — veto while reading):

- **`file` creates the whole index entry when none exists.** The commonest park is "no entry in `Canon/cast.json`" at all, and a `CastEntry` carries more than the voice block. `name`, `kind`, and `speaks` come from the outline cast line `file` already validates against; `debut` is the parked episode. Goal 1 (no hand-edited JSON) forces this.
- **A sheet is warned about, never required.** Sheet-less speaking guests are a supported state in this show today — the dialogue-check design (2026-12-12 spec) judges guests against the outline description precisely because new guests may have no sheet yet, and `cast-audit.py` already reports the gap. `file` prints the warning; writing the sheet stays Ryan's guided-session workflow, outside this design (see non-goals).
- **Promoting a seen-but-silent character to speaking needs no `--force`.** The approved outline tagging them `speaks` is itself Ryan's ruling that the silence ended; `file` honors it and prints loudly that it is replacing a ruled `silent: true` with a voice.
- **Losing candidates are removed from the account at `file` time.** `render` logs every library voice it adds; `file` removes the ones that lost — after cross-checking each appears nowhere in `Canon/cast.json`, because one audition's loser can be another seat's filed voice — and logs the removals. `--keep-voices` skips the cleanup. Removal is reversible (the library original is untouched and re-addable), which is why this is a default and not a question. If §7's slot check finds adds consume slots, `render` additionally prints remaining slots at every add.

**6.35 What is record and what is scratch** (my call, builder check 2026-12-13). `shortlist.json` and `audition-log.json` are the durable record — the per-character analog of the recast's `CASTING.md`, but inside the show repo — and `audition.py file` ends with a git commit of `Canon/cast.json` plus that character's log, by explicit path. The take WAVs are scratch: gitignored, reproducible at a known credit cost, and described by the log (voice id, lines, fx) well enough that nothing is lost when they go.

**6.4 Retirements (the dead clone-WAV path).** `console/server/gates.ts`'s `castingOf`/`guestRefsDirOf` and the Gate page's WAV-take picker; the `audio.guestRefsDir` config key and its `checkGuestRefsDir` validator (`engine/src/show-config.ts:108`, retirement already deferred once to "Plan L2" — this design is that retirement for the voice half); `scripts/design-voice.py` (the Qwen3 clone designer, dead under the no-clones ruling); the `guest-refs/` convention wherever prompt or gate copy still names it. The casting gate itself stays, its `purpose` and gate/reject templates rewritten to what it still is: the pre-render TTS-manifest checkpoint.

## 7 · Verify in build

- **Shared-voice slot behavior over REST.** The 19-seat recast added library voices at zero slot cost via the MCP; whether `POST /v1/voices/add` behaves the same over REST is unverified. The build verifies with one add and the script surfaces whatever the truth is (slots used, if any, printed at add time).
- **`preview_url` coverage.** Assumed present on effectively all library voices; the search route must degrade gracefully (row without a player) when absent.
- **Audition-time sampling of vendor presets** (hearing ElevenLabs' stock `robot` next to a drafted chain) is a nice-to-have; it is in scope only if `audio_effects` filter presets prove compatible with `pcm_24000` on a real call, and it never files.

## 8 · What's left to the builder

- Line selection for the default audition text (how many lines, which ones — most characteristic beats first-N; builder's judgment, overridable with `--text`).
- Exact shortlist.json / audition-log.json shapes.
- Casting page layout and the audio-pane reuse mechanics.
- Search-route paging and rate handling.

## 9 · Change log

- **2026-12-13 — builder check folded in.** Four resolutions in §6.3/§6.35 (full-entry creation, sheet warning, silent-promotion rule, losing-candidate cleanup, record-vs-scratch), and §5.2 corrected: the shortlist write is a new fenced route, not reuse of the picks mechanism.
- **2026-12-13 — created.** From Ryan's rulings of 2026-12-13: the recast flow's shape is kept (Ryan browses and rules, Claude crunches); the browse surface moves to a console Casting page fed by the library API and free preview clips; auditions render real lines through the production chain; fx are described in plain words and drafted as ffmpeg chains; the local fx chain is the only fx system of record; language is pinned English at show level; approach A picked over the console-only gate and the runbook.
