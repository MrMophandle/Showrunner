# Casting: guided per-character flow with in-console auditions — design

**Status: APPROVED by Ryan 2026-12-18 ("build it!").** The flow was agreed in conversation on
2026-12-17/18, triggered by the first real use of the Casting page (s02e04's Fenn and Ward Tech).

## Intent

The Casting page today is one screen holding three always-visible sections: the needs list, a
library search whose "add to shortlist" buttons sit disabled until a character is chosen, and the
chosen character's shortlist-and-takes panel at the bottom. Picks for every character are held in
memory at once. Ryan's verdict after first use: "a confusing way of doing it." Separately, the
render and file steps live in the terminal, so the page cannot finish the job it starts.

What Ryan asked for, in his words: click the first character that needs casting and "the screen
shifts to me JUST picking for that character"; clicking a candidate means "the console immediately
starts creating script dialog in that voice"; when the dialogue is ready, a button appears near
that voice to "preview dialog, and/or finalize my selection (actually cast that voice as that
person)".

## Goals

- The landing view is only the list of who needs a voice; clicking a character replaces the screen
  with that one character's casting: search, candidates, takes, nothing else, with a way back.
- Clicking a candidate starts rendering that character's real script lines in that voice
  immediately, in the background, on the console server.
- A candidate row shows its own state: waiting to render, rendering, failed (with the error), or
  ready — and when ready carries players for the takes and a cast button.
- The cast button files the voice onto the seat for real: `audition.py file` semantics — seat
  written LOCKED, losing auditioned voices deleted from the ElevenLabs workspace, single-seat gain
  calibration, git commit.
- A character whose lines are not attributed by name in any script (s02e04's Ward Tech) gets a
  text box to paste audition lines into; a character with attributed lines shows the lines that
  will render.

## Non-goals

- No reimplementation of rendering or filing in TypeScript: `scripts/audition.py` stays the only
  writer of takes, the audition log, and the seat.
- No editing of script-extracted lines; the box is only for characters whose extraction finds none.
- No cancelling a running render, and no recast of an already-locked seat from the page (the
  terminal's `audition.py file --force` keeps that).
- No change to who the page lists: outline-declared speakers only, as `castingNeeds` already does.
- No SSE for job state; the page polls while a job is live and stops when idle.

## Anti-goals

- The page must never echo `ELEVENLABS_API_KEY` (existing rule in `server/casting.ts` holds).
- No double-billing: one click spawns one render; the server refuses a second audition of a voice
  whose job is queued or running, and **never auto-retries a failed job** — re-clicking after a
  failure is the operator's deliberate act (engine-wide rule: a billed call is never re-issued
  automatically).

## Constraints

- `ELEVENLABS_API_KEY` comes from the console server's environment only (the launcher injects it);
  the spawned `audition.py` inherits it.
- One job at a time per character: `audition-log.json` is read-modify-write inside `audition.py`,
  so concurrent renders for one slug would lose updates. Jobs queue FIFO per slug.
- Renders are billed: a render click costs one library add (`POST /v1/voices/add`, first use of a
  shared voice) plus up to three takes in that voice. Library browsing and `preview_url` playback
  stay free.
- `audition.py render --voice <id>` resolves the voice's `public_owner_id` from
  `Production/casting/<slug>/shortlist.json`, so the server records the clicked candidate there
  before spawning.

## Approaches considered

1. **Console server spawns `scripts/audition.py` per click (chosen).** Reuses the only tested
   render/file implementation; the console stays an orchestrator, as it already is for episode and
   setup workers. My call, stated in conversation.
2. Port render/file into the console server in TypeScript — duplicates engine code and drifts from
   the CLI; rejected.
3. Model auditions as pipeline runs — drags episode machinery (locks, run logs, stages) into a
   non-episode activity; rejected.

## The decided design

### Server (`console/server/casting.ts`, routes in `server/app.ts`)

- **Job record.** `Production/casting/<slug>/jobs/<voice_id>.<kind>.json` where kind is `render` or
  `file`: `{ kind, state: "queued" | "running" | "done" | "failed", console_pid, pid?, started_at,
  finished_at?, error? }`. Status reads are disk plus liveness: a `running` job whose `pid` is dead,
  or a `queued`/`running` job whose `console_pid` is not the current server process, reads as
  `failed` with "the render died or the console restarted; audition this voice again". Child
  stdout/stderr append to `Production/casting/<slug>/audition.out`; a failed job's `error` carries
  the stderr tail.
- **`POST /api/shows/:show/casting/:slug/auditions`**, body `{ voice, lines? }` where `voice` is a
  search candidate (`voice_id` matching `/^[A-Za-z0-9]+$/` required; `public_owner_id`, `name`
  carried along) and `lines` is the pasted text for extraction-less characters. The route: refuses
  409 when that voice's render job is queued or running, or when the character is already
  `voiceReady`; merges the voice into `shortlist.json` (deduped by `voice_id`); writes `lines` to
  `<castingDir>/lines.txt` when given; enqueues and (when the slug's queue is idle) spawns
  `<auditionCommand> render --character <slug> --voice <voice_id> --episode <need.episodeId>
  --show-root <root>` plus `--text <castingDir>/lines.txt` when lines were given.
  `auditionCommand` defaults to `["uv", "run", "--project", <engineRoot>/scripts, "python",
  <engineRoot>/scripts/audition.py]` and is an `AppDeps` seam like `setupWorkerCommand`.
- **`POST /api/shows/:show/casting/:slug/cast`**, body `{ voice_id, direction }`: refuses 400 on an
  empty direction, 409 while any job for the slug is queued or running, 409 when the slug is not in
  `castingNeeds` (already cast). Spawns `<auditionCommand> file --character <slug> --voice
  <voice_id> --direction <direction> --episode <need.episodeId> --show-root <root>` as a `file`
  job. `audition.py file` itself writes the LOCKED seat, deletes losing voices, calibrates, and
  commits.
- **`GET /api/shows/:show/casting/:slug/takes`** grows two fields alongside `takes`/`log`/
  `shortlist`: `jobs` (the liveness-checked job records) and `lines` — `{ source: "script",
  lines: string[] }` from a TypeScript port of `audition.py`'s `extract_lines` (same quoted-span
  regex including curly quotes, same paragraph test, the 3 longest in script order) over the
  need's episode script, or `{ source: "none", lines: [] }` when extraction finds nothing.
- Write routes respect the existing read-only/`canAct` gating exactly as the shortlist POST does.

### Client (`console/src/pages/Casting.tsx`, route in `App.tsx`)

- Two routes: `casting` (the needs list; each row links to its character) and `casting/:slug` (the
  detail screen). The old three-section single screen, including "Save Shortlist" and the held
  multi-character picks, is retired.
- Detail screen, top to bottom: back link and header (name, tags, episode, script link); the
  audition-lines panel (script lines shown as quiet text, or a textarea with a plain-register
  explanation when the script never names the character); a direction textarea ("how the lines
  should be read — required to cast"); the search form (fields unchanged); results and previously
  auditioned voices as rows.
- A voice row's state machine, driven by polling the takes route every ~2.5 s while any job is
  queued/running: button "audition this voice" → "waiting to render" → "rendering…" → on `failed`,
  the error plus the button back, labeled "audition again" → on takes present, inline take players
  plus "Cast as <Name>" (enabled only when the direction box is non-empty). Casting shows
  "casting…" until the needs refetch drops the slug, then navigates back to the list.
- Voices auditioned earlier (union of `shortlist.json`, takes, and jobs) render as rows even after
  a reload or a new search, so the search results list stays ephemeral and nothing is lost.
- All screen copy in plain register (the standing UI-copy rule).

## What is left to the builder

Exact CSS, the poll interval, the stderr-tail length on failed jobs, job-file field layout beyond
the states named above, and test fixture shape (a fake audition command mirroring
`fixtures/fake-setup-worker.mjs`).
