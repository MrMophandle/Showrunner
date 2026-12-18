# Casting Guided Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Casting page becomes a guided per-character flow: click a character, search, click a candidate to render auditions immediately on the server, preview the takes, and cast the voice — all from the page.

**Architecture:** The console server wraps `scripts/audition.py` (spawned per click, one job at a time per character, state in per-voice job files under `Production/casting/<slug>/jobs/`), and the client splits into a needs-list page and a per-character detail page whose candidate rows poll job state. No render or file logic is reimplemented; `audition.py` stays the only writer of takes, the audition log, and the seat.

**Tech Stack:** Hono routes + `node:child_process` spawn (existing `spawnSetupWorker` pattern, `console/server/bible.ts:331`), React + react-router, vitest + testing-library.

**Spec:** `docs/specs/2026-12-18-casting-guided-flow-design.md`

## Global Constraints

- `ELEVENLABS_API_KEY` is never placed in a response body, an error message, or a log line (`console/server/casting.ts:17-20` rule holds for every new route).
- A billed call is never re-issued automatically: the server spawns one render per audition POST, refuses 409 while that voice's render job is queued or running, and nothing in client or server retries a failed job — "audition again" is a fresh operator click.
- Default spawn command, exactly: `["uv", "run", "--project", path.join(ctx.engineRoot, "scripts"), "python", path.join(ctx.engineRoot, "scripts", "audition.py")]`, overridable via `AppDeps.auditionCommand` (the `setupWorkerCommand` pattern, `console/server/app.ts:209-210`).
- Job files live at `Production/casting/<slug>/jobs/<voice_id>.<kind>.json`, kind `render` or `file`; states are exactly `"queued" | "running" | "done" | "failed"`.
- One job at a time per (show, slug): jobs queue FIFO; `audition-log.json` is read-modify-write inside `audition.py` and must never see two concurrent writers.
- Child stdout/stderr append to `Production/casting/<slug>/audition.out`; a failed job's `error` is the last 400 characters of that file's new output plus the exit code.
- Read-only shows: POSTs are already refused 403 by `console/server/app.ts:444`; the client disables the spending buttons when `canAct` is false.
- Screen copy, exact strings: button `audition this voice`; states `waiting to render`, `rendering…`; failed-state button `audition again`; cast button `Cast as <Name>`; direction hint `how the lines should be read — required to cast`.
- Voice ids from the client must match `/^[A-Za-z0-9]+$/` before reaching an argv or a path.

## Review Focus

- A fast double-click on "audition this voice" must bill once, not twice (pinned: Task 2 409 test).
- A console restart mid-render must not leave a row saying "rendering…" forever (pinned: Task 2 stale-job test).
- A deep link to `/casting/<slug>` for an already-cast character must offer no spending buttons and no crash (pinned: Task 3 409 test, Task 4 cleared-state test).
- A script written with curly quotes only must still yield audition lines (pinned: Task 1 curly-quote test).
- A failed render must surface its error and wait for a deliberate re-click, with no automatic retry from the polling loop (pinned: Task 4 failed-row test asserting no unprompted POST).

---

### Task 1: Audition-line extraction in TypeScript

**Files:**
- Modify: `console/server/casting.ts`
- Test: `console/test/casting.test.ts` (extend)

**Interfaces:**
- Consumes: nothing new.
- Produces: `export function extractAuditionLines(script: string, displayName: string, n: number): string[]` — a port of `scripts/audition.py:extract_lines` (audition.py:85-96): quoted spans matching `/"([^"\n]+)"|“([^”\n]+)”/g` from paragraphs (split on `/\n\s*\n/`) where `displayName` appears as a whole word outside the quotes (test the paragraph with quoted spans replaced by a space, name matched with `(?<!\w)` / `(?!\w)` boundaries); return the `n` longest spans, kept in script order.

- [ ] **Step 1: Write the failing tests** in `console/test/casting.test.ts`, a new `describe("extractAuditionLines")`:

```ts
test("returns the n longest quoted spans, in script order, from paragraphs naming the speaker", ...)
// script: 4 paragraphs attributing lines to Fenn of lengths 10/40/30/20 chars → n=3 returns the
// 40/30/20 ones in their original order.
test("reads curly quotes", ...)
// a paragraph with “Not much,” said Fenn. → ["Not much,"]
test("a name that only appears inside quotes does not attribute the paragraph", ...)
// paragraph: "Fenn is late," said Sarn. → extractAuditionLines(script, "Fenn", 3) === []
test("a name absent from the script returns no lines", ...)
```

- [ ] **Step 2: Run them** — `npm test -w console -- casting` — Expected: FAIL, `extractAuditionLines is not a function`.
- [ ] **Step 3: Implement `extractAuditionLines` in `console/server/casting.ts`** per the Produces block.
- [ ] **Step 4: Run them** — Expected: PASS, no other casting test broken.
- [ ] **Step 5: Commit** — `git add console/server/casting.ts console/test/casting.test.ts && git commit -m "feat: port audition-line extraction to the console server"`.

### Task 2: Audition jobs — the render click

**Files:**
- Modify: `console/server/casting.ts`, `console/server/app.ts`
- Create: `console/test/fixtures/fake-audition.mjs`
- Test: `console/test/casting.test.ts` (extend)

**Interfaces:**
- Consumes: `extractAuditionLines` (Task 1); `castingNeeds`, `writeShortlist`, `castingDir`, `CastingRefusal` (existing); `AppDeps` seam pattern.
- Produces:
  - `export interface AuditionJob { kind: "render" | "file"; state: "queued" | "running" | "done" | "failed"; voice_id: string; console_pid: number; pid?: number; started_at: string; finished_at?: string; error?: string }`
  - `export async function readJobs(ctx: ShowContext, slug: string): Promise<AuditionJob[]>` — reads `jobs/*.json`, liveness-checked: a `running` job whose `pid` no longer answers `process.kill(pid, 0)`, or a `queued`/`running` job whose `console_pid !== process.pid`, is returned as `failed` with error `the render died or the console restarted; audition this voice again` (and the file is rewritten so the state sticks).
  - `export async function startAudition(ctx: ShowContext, slug: string, body: Record<string, unknown>, command: string[]): Promise<AuditionJob>` — validates `body.voice.voice_id` against `/^[A-Za-z0-9]+$/` (400 `CastingRefusal` otherwise); 409 when the slug is not in `castingNeeds` (`this character is not awaiting a voice`) or when that voice's render job is queued/running (`this voice is already rendering; it appears below when it finishes`); merges the voice into `shortlist.json` deduped by `voice_id`; when `body.lines` is a non-empty string writes it to `<castingDir>/lines.txt`; writes the `queued` job file; chains onto the slug's in-memory FIFO (`Map<string, Promise<void>>` keyed `${ctx.showRoot}:${slug}`), each job updating its file to `running` (with `pid`) at spawn and `done`/`failed` on exit. Render argv: `[...command, "render", "--character", slug, "--voice", voice_id, "--episode", need.episodeId, "--show-root", ctx.showRoot]` plus `["--text", <castingDir>/lines.txt]` when lines were given. Spawn attached (not detached), stdio appended to `audition.out`.
  - Route `POST /api/shows/:show/casting/:slug/auditions` → 202 `{ job }`; route `GET …/casting/:slug/takes` response grows `jobs: AuditionJob[]` and `lines: { source: "script" | "none"; lines: string[] }` (extraction over the need's `Episodes/<episodeId>/script.md` with the need's `name`, n=3; `{source:"none",lines:[]}` when the slug is not in needs or extraction finds nothing).
- Fixture `fake-audition.mjs`: parses `--`-prefixed argv pairs after the subcommand; appends one JSON line `{subcommand, args}` to `<show-root>/<FAKE_AUDITION_PRODUCTION_DIR ?? "Production">/casting/<character>/fake-audition-argv.jsonl`; on `render` with `FAKE_AUDITION_MODE` unset writes `<castingDir>/<voice>-take1.wav` (any bytes) and exits 0; with `FAKE_AUDITION_MODE=fail` prints `boom` to stderr and exits 2; on `file` exits 0.

- [ ] **Step 1: Write the failing tests**, `describe("audition jobs")`:

```ts
test("an audition click renders takes and lands the job at done", ...)
// appWith + deps.auditionCommand = ["node", FAKE_AUDITION]; seed outline with "- Fenn (guest, speaks)"
// and a script.md giving Fenn quoted lines; POST {voice:{voice_id:"Abc123", public_owner_id:"o1",
// name:"Alice"}} → 202 state queued|running; waitFor job done; GET takes → take listed for Abc123,
// jobs[0].state === "done"; shortlist.json holds the voice; argv log shows
// ["render","--character",slug,"--voice","Abc123","--episode","s02e04","--show-root",root] pairs.
test("pasted lines travel as --text", ...)   // body.lines "Line one." → argv has --text …/lines.txt, file content matches
test("a failed render reports the stderr tail and stays re-clickable", ...)  // FAKE_AUDITION_MODE=fail → waitFor failed; error contains "boom"; a second POST now answers 202
test("a second click while the voice renders is refused", ...)  // hand-write a running job file with pid: process.pid, console_pid: process.pid → POST → 409
test("a running job from a dead console reads as failed", ...)  // job file running with console_pid: process.pid+1 and a dead pid → GET takes → state failed, error names the restart
test("a character not awaiting a voice is refused", ...)  // slug not in any outline → POST → 409
test("a bad voice id is refused before any path or argv", ...)  // voice_id "../x" → 400
test("the takes answer carries the script lines", ...)  // GET takes → lines.source "script", 3 longest Fenn quotes; for a slug whose script never names them → source "none"
```

- [ ] **Step 2: Run them** — Expected: FAIL (routes 404, functions missing).
- [ ] **Step 3: Implement** fixture, `AuditionJob`/`readJobs`/`startAudition`, `AppDeps.auditionCommand`, the two route changes.
- [ ] **Step 4: Run the console suite** — `npm test -w console` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: an audition click renders takes on the console server"` with the four files.

### Task 3: The cast click

**Files:**
- Modify: `console/server/casting.ts`, `console/server/app.ts`
- Test: `console/test/casting.test.ts` (extend)

**Interfaces:**
- Consumes: Task 2's job machinery, queue, fixture, and `readJobs`.
- Produces: `export async function startCast(ctx: ShowContext, slug: string, voiceId: string, direction: string, command: string[]): Promise<AuditionJob>` — 400 when `direction.trim() === ""` (`a delivery direction is required to cast`); 400 on a bad voice id; 409 when any job for the slug is queued/running (`casting waits for the current render to finish`); 409 when the slug is not in `castingNeeds`; otherwise a `file`-kind job (file `jobs/<voice_id>.file.json`) spawning `[...command, "file", "--character", slug, "--voice", voiceId, "--direction", direction, "--episode", need.episodeId, "--show-root", ctx.showRoot]` through the same per-slug queue. Route `POST /api/shows/:show/casting/:slug/cast` → 202 `{ job }`.

- [ ] **Step 1: Write the failing tests**, `describe("the cast click")`:

```ts
test("casting spawns audition.py file with the direction and lands at done", ...)  // argv log asserts the exact file argv; job done
test("an empty direction is refused", ...)             // direction "  " → 400
test("casting is refused while a render is live", ...) // hand-written running job → 409
test("casting a character who is not awaiting a voice is refused", ...) // → 409
```

- [ ] **Step 2: Run them** — Expected: FAIL (route 404).
- [ ] **Step 3: Implement `startCast` and the route.**
- [ ] **Step 4: Run the console suite** — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: the cast button files a voice from the console"`.

### Task 4: The two-screen client

**Files:**
- Modify: `console/src/pages/Casting.tsx` (becomes the list), `console/src/App.tsx` (add `casting/:slug` route)
- Create: `console/src/pages/CastingCharacter.tsx`
- Test: `console/test/client/casting-page.test.tsx` (new; harness copied from `board-page.test.tsx` — stubFetch + MemoryRouter + ConsoleContext)

**Interfaces:**
- Consumes: `GET …/casting` (needs), `GET …/casting/:slug/takes` (now with `jobs`, `lines`), `POST …/casting/:slug/auditions`, `POST …/casting/:slug/cast`; `useApi`, `post`, `showPath` from `console/src/api.ts`.
- Produces: `Casting` — only the needs list; each row `<Link to={n.slug}>` with name, episode, tags, script link; the existing empty-state line kept. `CastingCharacter` — reads `:slug` via `useParams`; header with back link (`◂ casting`), name, tags, episode, script link; lines panel (source `script` → the lines as quiet text under `auditions render these script lines`; source `none` → a textarea under `the script never names this character's lines; paste the lines to audition`, and the audition buttons stay disabled until it is non-empty); direction textarea labeled with the exact hint string; the search form and candidate rows (fields and preview players unchanged from today's page); every voice row (search results ∪ shortlist ∪ jobs ∪ takes, deduped by voice_id) driven by one state machine: no job/takes → `audition this voice`; queued → `waiting to render`; running → `rendering…`; failed → the job error plus `audition again`; takes present → inline `<audio>` players per take plus `Cast as <Name>` (disabled until the direction box is non-empty or when `canAct` is false). Polling: while any job is queued/running, refetch takes every 2500 ms and stop when idle; after a cast job lands done, refetch needs and navigate back to the list. When the needs list has loaded and the slug is not in it, the screen shows only the header and the line `this character has a filed voice.` — no search, no audition or cast buttons.

- [ ] **Step 1: Write the failing tests**:

```ts
test("the casting list links each character to their own screen", ...)
test("an audition click posts the voice and the row says rendering", ...)
test("a finished render shows the take player and casting needs a direction", ...)  // cast button disabled, type direction → enabled; click → POST body {voice_id, direction}
test("a character the script never names gets the lines box and no audition until it is filled", ...)
test("a failed render shows the error and waits for the operator", ...)  // fetch-call count proves no unprompted audition POST
test("a character who already has a voice gets a cleared screen with no spending buttons", ...)
```

- [ ] **Step 2: Run them** — Expected: FAIL (no `casting/:slug` route, no `CastingCharacter`).
- [ ] **Step 3: Implement** the route split, the list page cut-down, and `CastingCharacter.tsx`.
- [ ] **Step 4: Run the whole console suite and typecheck** — `npm test -w console && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: casting is a guided per-character screen"`.
