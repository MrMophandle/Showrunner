# Season Slate → Episode Creator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Board surfaces the season plan's unproduced episode rows, and the New Episode form can start a new episode from one of them.

**Architecture:** One read-only server module (`console/server/slate.ts`) parses `Canon/season-*.md` §The slate leniently and serves the rows that have no episode directory yet; the Board renders a strip of those rows; the New Episode form gains a picker that prefills id and premise from a chosen row. No new write path — `POST /api/shows/:show/episodes` is untouched.

**Tech Stack:** Hono route + plain-TS parser (console/server), React (console/src), vitest with the existing server-test and client-test harnesses.

**Spec:** docs/specs/2026-12-15-season-slate-design.md (APPROVED 2026-12-15). Its governing principle binds every task: **the console adapts to the slate; the slate never adapts to the console.** A row the parser cannot read is skipped with a note, never an error.

## Global Constraints

- No new write routes, and no change to `POST /api/shows/:show/episodes` or its `wx` never-overwrite behavior.
- The parser never throws on malformed input and the route never answers non-200 for a readable show: a bad row becomes a `notes` entry, a missing section or missing season file becomes `{rows: [], notes: []}`.
- The Board shows titles, status, and word counts — never the concept text.
- The premise is a snapshot: after prefill, the textarea's edited content is what posts; nothing re-reads the slate at submit time.
- Test fixtures use synthetic harbor-lights-style slate files — never Dead Light's own prose.
- Tests make zero network calls; everything is local filesystem through the existing test ctx.
- Suites: `npm test -w console` and root `npm run typecheck` green after every task; root `npm run build` green in Task 3.
- Commits end with: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## Review Focus

1. **A malformed row must not take its neighbors down.** A slate table containing one row with a non-integer episode number and one pipe-less junk line still serves every well-formed row, with one note per unreadable row — pinned by `slate.test.ts` (Task 1, Step 1 list, test "serves the readable rows and notes the unreadable ones").
2. **A produced episode must never resurface.** A row whose derived id has an `Episodes/<id>/` directory is absent from the payload — pinned by `slate.test.ts` (Task 1, test "filters rows that already have an episode directory").
3. **The operator's edits win over the slate.** Prefill then edit then submit posts the edited text, not the row's concept — pinned by the `NewEpisode` client test (Task 2, test "posts the edited premise, not the slate row's").
4. **A read-only show gets the information without the affordance.** The Board strip renders for a read-only show, but no create affordance and no form — pinned by `board-page.test.tsx` (Task 3, test "read-only show shows the slate strip without create").
5. **A show with no season files stays exactly as it is today.** `{rows: [], notes: []}` and a Board with no strip — pinned by `slate.test.ts` (Task 1, empty-state test) and `board-page.test.tsx` (Task 3, "no strip when the slate is empty").

---

### Task 1: Slate parser and route (`console/server/slate.ts`)

**Files:**
- Create: `console/server/slate.ts`
- Modify: `console/server/app.ts` (mount one GET beside the casting mounts, ~app.ts:87)
- Modify: `console/shared/types.ts` (add `SlateRow`)
- Test: `console/test/slate.test.ts` (new; copy the ctx/app harness style of `console/test/casting.test.ts`)

**Interfaces:**
- Consumes: `ctx.show.canonDir` (as `console/server/bible.ts:90` does), `ctx.episodesDir`, `ctx.showRoot` from the existing show context.
- Produces (Tasks 2 and 3 rely on these exactly):

```ts
// console/shared/types.ts
export type SlateRow = {
  id: string;        // "s02e04"
  title: string;     // first **"…"** span in the Job cell, else "(untitled)"
  status: string;    // "RULED" | "DRAFT" | whatever the cell says, ** stripped
  concept: string;   // the whole Job cell, verbatim
  words: number;     // concept.split(/\s+/).length
};
```
- Route: `GET /api/shows/:show/slate` → `{rows: SlateRow[], notes: string[]}`, rows sorted by id.
- Exported for tests: `parseSlate(markdown: string, season: number): {rows: SlateRow[], notes: string[]}`.

- [ ] **Step 1: Write the failing tests** in `console/test/slate.test.ts`, with a synthetic fixture season file (harbor-lights voice) written by the test into the temp show's `Canon/season-2.md`:

```ts
// parseSlate unit tests:
test("parses a well-formed row into id, title, status, concept, words")
//   row: "| 4 | **DRAFT** | **\"The Parts We Don't Use\"** — The crew takes Opha to a clinic. | Trent | organ | clock |"
//   expect: {id: "s02e04", title: "The Parts We Don't Use", status: "DRAFT",
//            concept: startsWith("**\"The Parts We Don't Use\"**"), words: > 5}
test("serves the readable rows and notes the unreadable ones")
//   table with rows 4 (good), "| x | ... |" (non-integer), "garbage line no pipes", 6 (good)
//   expect rows s02e04 + s02e06, notes.length === 1  (the pipe-less line is not a table row at all — ignored silently)
test("a row with no bold-quoted span gets (untitled), never a skip")
test("no '## The slate' heading -> {rows: [], notes: []}")
// route tests:
test("GET /slate filters rows that already have an episode directory")
//   fixture has rows 4 and 5; mkdir Episodes/s02e05 -> payload holds only s02e04
test("GET /slate with no Canon/season-*.md -> 200 {rows: [], notes: []}")
test("GET /slate merges rows from several season files, sorted by id")
```

- [ ] **Step 2: Run them to confirm they fail** — `npm test -w console -- slate` — expect module-not-found / 404.
- [ ] **Step 3: Implement `parseSlate` and the route in `console/server/slate.ts`; mount in `app.ts`.** Parsing rules, exactly: a slate section starts at a line matching `/^## The slate\b/` and ends at the next `/^#{1,6} /` heading; within it, a candidate row is a line starting `|`; split on `|`; the first non-empty cell must parse as a positive integer (else: if the line had ≥4 cells, push one note naming the file and line number; otherwise ignore it — separator and header lines land here); the file's season number comes from the `season-(\d+).md` filename; id is `s%02de%02d`. Status = next cell with `**` stripped and trimmed. Title regex: `/\*\*"([^"]+)"\*\*/` with the `(untitled)` fallback. Existence filter via `stat` on `path.join(showRoot, episodesDir, id)`.
- [ ] **Step 4: Run the new tests to green, then the whole console suite and root typecheck.**
- [ ] **Step 5: Commit** — `feat: console slate route — season plan rows the Board can offer`.

### Task 2: The picker in `NewEpisode`

**Files:**
- Modify: `console/src/components/NewEpisode.tsx`
- Test: `console/test/client/new-episode.test.tsx` (new; copy the render/fake-post harness style of `console/test/client/gate-page.test.tsx` — the house client harness is real, see also `board-page.test.tsx`)

**Interfaces:**
- Consumes: `SlateRow` from shared/types (Task 1).
- Produces: `NewEpisode` gains two optional props, which Task 3 wires:

```ts
slate?: SlateRow[];        // rows to offer; absent/empty -> the form renders exactly as today
preselect?: string | null; // a row id; when set, the picker starts on that row, prefilled
```

- [ ] **Step 1: Write the failing client tests:**

```ts
test("no slate prop -> no picker rendered (the form is unchanged)")
test("choosing a row prefills id and premise, both still editable")
test("posts the edited premise, not the slate row's")   // Review Focus 3
test("a DRAFT row shows the non-blocking note; a RULED row shows none")
//   note text, exactly: This row is still DRAFT in the season plan — pending an episode-by-episode walkthrough.
test("preselect starts the form on that row, prefilled")
```

- [ ] **Step 2: Run to confirm they fail.**
- [ ] **Step 3: Implement.** A `<select>` above the id field: one option per row, labeled `s02e04 — "The Parts We Don't Use" — DRAFT`, plus a leading blank option (the default). Choosing a row calls the existing `setId`/`setPremise` state setters — after that the slate is not consulted again (snapshot). Choosing the blank option clears nothing the operator has typed.
- [ ] **Step 4: Run the new tests, the console suite, and typecheck to green.**
- [ ] **Step 5: Commit** — `feat: new-episode form offers the season slate's rows`.

### Task 3: The Board strip and wiring

**Files:**
- Modify: `console/src/pages/Board.tsx` (fetch the slate; render the strip under the episode rows; pass `slate`/`preselect` to `NewEpisode`)
- Modify: `console/src/console.css` (strip classes, matching the console's existing list idiom)
- Test: extend `console/test/client/board-page.test.tsx`

**Interfaces:**
- Consumes: `GET /api/shows/:show/slate` (Task 1) via the house `useApi`/`getJson` helpers; `NewEpisode`'s `slate`/`preselect` props (Task 2); `ShowInfo.readOnly` (Board already reads it, Board.tsx:21).

- [ ] **Step 1: Write the failing tests** in `board-page.test.tsx`, faking the slate route the way the file's existing tests fake their routes:

```ts
test("slate rows render under the episodes: id, title, status, 'concept ready (N words)'")
test("the strip never contains the concept text")
test("create on a strip row opens the form preselected on that row")
test("read-only show shows the slate strip without create")   // Review Focus 4
test("no strip when the slate is empty")                      // Review Focus 5
test("slate notes render as one quiet line, not an error")
//   e.g.: couldn't read a row in season-2.md (line 81)
```

- [ ] **Step 2: Run to confirm they fail.**
- [ ] **Step 3: Implement.** Strip row format, exactly: `s02e04 — "The Parts We Don't Use" — DRAFT — concept ready (210 words)` with a `create` affordance (hidden when `readOnly`); `create` sets the Board's `preselect` state and opens the `NewEpisode` `<details>`. A failed slate fetch renders nothing extra — the Board must look exactly as it does today (the route answering `{rows: [], notes: []}` and the route being unreachable are the same non-event to the operator).
- [ ] **Step 4: Run the console suite, root typecheck, and root `npm run build` to green.**
- [ ] **Step 5: Commit** — `feat: Board offers the season slate's unproduced rows`.
