# Console Flow Seams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the seams between the console's screens that the 2026-12-19 UX review found: remedy copy that can misdirect, a casting loop that closes only through the operator's memory, a front door that never says which show needs you, billed clicks that never say so, and a consistency sweep (review items 1, 2, 3, 4, 7, 8, 9).

**Architecture:** The engine classifies each missing reference as `kind: "voice" | "file"` at the one place every class is born (`missingRefs`), and the classification rides the existing `EpisodeRow` fetch to every screen that prints a remedy. The Shows front door reuses the Board's own projections through a new `attentionRow` picker that `titleFor` is refactored onto, so the tab and the front door cannot rank differently. The takes route gains a server-computed `filed` flag because only the server can read the cast index.

**Tech Stack:** TypeScript, Hono (console server), React 18 + react-router 7 (console client), vitest (engine suite in `engine/`, console suite in `console/`; client tests are jsdom via per-file pragma).

**Spec:** `docs/specs/2026-12-19-console-flow-seams-design.md`

## Global Constraints

- UI copy stays in the console's plain register: full sentences describing the thing, lowercase on the casting screens, no pattern names (spec Constraints; memory `ui-copy-plain-register`).
- Ruling 2026-10-15: one situation vocabulary, one claim once. The Shows line reuses the Board's five subjects or it does not ship (spec Anti-goals).
- Ruling H-03: a read-only show renders an explanation line (`readOnlyLine`), never a button that will be refused.
- `EpisodeRow` stays the one shape a Board row needs with no run open; new facts ride existing fetches.
- No change to which steps run or what any gate does; the engine change is confined to `missingRefs`'s return shape and the `refs-ready` guard's message text. No change to the Gate page.
- Every reference-line's **wording stays verbatim** — only the shape around it changes.
- TDD throughout. Console tests resolve `@showrunner/engine` from `engine/dist`, so the engine must be rebuilt (`npm run build` in `engine/`) before console tasks run against Task 1's change.
- Commits end with `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## Review Focus

- A run failed at `refs-ready` holding **both** voice- and file-kind entries: the Board's casting link must render and the parked entry must list only the file lines — pinned by tests in Task 2 (link present) and Task 3 (file lines only).
- `titleFor` must be byte-identical through the refactor for every status mix, including archived-only and read-only shows — pinned in Task 4 by keeping every existing `doc-title.test.ts` case green plus an archived-only case.
- `clip` at the boundary: 120-char text unchanged, 121-char text comes back exactly 120 ending `…` — pinned in Task 4.
- A writable show whose `/episodes` fetch fails on the front door must say `could not read the episodes: <error>`, never render silence — pinned in Task 5.
- A takes URL on a show with no cast index at all must answer `filed: false` and the client must render the unknown-address line, not the filed claim — pinned in Tasks 6 and 7.

---

### Task 1: The engine classifies missing references and the guard splits its remedy

**Files:**
- Modify: `engine/src/needs.ts:109-150` (`missingRefs`), plus a new exported helper beside it
- Modify: `engine/src/pipelines/episode.ts:353-358` (the `refs-ready` guard)
- Test: `engine/test/needs.test.ts` (the `missingRefs` describe block, lines ~125-310), `engine/test/episode-pipeline.test.ts:583`

**Interfaces:**
- Produces: `export interface MissingRef { kind: "voice" | "file"; line: string }` in `engine/src/needs.ts` (reaches `@showrunner/engine` via the existing `export * from "./needs.js"` in `engine/src/index.ts`).
- Produces: `missingRefs(showRoot: string, episodeId: string, show: ShowConfig): Promise<MissingRef[]>` — same name, new element type.
- Produces: `export function refsMessage(missing: MissingRef[]): string` in `engine/src/needs.ts` — the full `NEEDS_REFS: …` guard message; the guard calls it so the three variants are unit-testable without running a pipeline.
- `episodeNeeds` (needs.ts:177) keeps testing `.length` — boolean `Needs` unchanged.

The doc comment on `MissingRef` must carry the spec's warning verbatim in substance: `"voice"` is fixable on the console's Casting page — exactly the entries `castingNeeds` (`console/server/casting.ts`) will list; `"file"` is fixed by editing the file the line names; a "voice" entry the Casting page would not list recreates the misdirection this type exists to prevent.

Kind per class (the `line` strings keep today's wording verbatim):

| needs.ts line | class | kind |
|---|---|---|
| :115 | no readable `## Cast` section | file |
| :119 | no cast index at all | file |
| :122 | cast line not in the `- <Name> (<tags>)` grammar | file |
| :130 | tags name none of recurring, guest, location | file |
| :135 | no entry in cast.json | voice |
| :140 | no voice in cast.json | voice |
| :141 | voice not LOCKED | voice |
| :146 | voice WAV missing on disk | file |

`refsMessage` composes from the kinds present (lines joined `"; "` in order, exactly as today):

- only voice entries: `NEEDS_REFS: <lines> — cast voices from the console's Casting page`
- only file entries: `NEEDS_REFS: <lines> — each item names the file to fix`
- both: `NEEDS_REFS: <lines> — cast voices from the console's Casting page; the rest name the files to fix`

- [ ] **Step 1: Update the `missingRefs` assertions in `engine/test/needs.test.ts` to the new shape**

Every existing `expect(await missingRefs(...)).toEqual([...])` keeps its line strings and wraps each in `{ kind, line }` per the table above. The existing cases already cover: no-cast-section (`NO_CAST`, kind file), no index (`NO_INDEX`, kind file), malformed grammar (file), bad tags (file), no entry (voice), no voice (voice), not LOCKED (voice), WAV missing (file). Add three new tests for the message helper:

```ts
it("refsMessage points voice-kind failures at the Casting page", () => {
  expect(refsMessage([{ kind: "voice", line: "Vale: no voice in Canon/cast.json (key vale)" }]))
    .toBe("NEEDS_REFS: Vale: no voice in Canon/cast.json (key vale) — cast voices from the console's Casting page");
});
it("refsMessage points file-kind failures at the files", () => {
  expect(refsMessage([{ kind: "file", line: "Vale: voice WAV missing at Production/voice-refs/vale.wav (Canon/cast.json key vale)" }]))
    .toBe("NEEDS_REFS: Vale: voice WAV missing at Production/voice-refs/vale.wav (Canon/cast.json key vale) — each item names the file to fix");
});
it("refsMessage names both remedies when both kinds are present", () => {
  const msg = refsMessage([{ kind: "voice", line: "a" }, { kind: "file", line: "b" }]);
  expect(msg).toBe("NEEDS_REFS: a; b — cast voices from the console's Casting page; the rest name the files to fix");
});
```

- [ ] **Step 2: Run the test file to verify it fails**

Run (from `engine/`): `npx vitest run test/needs.test.ts`
Expected: FAIL — `refsMessage` is not exported, and every `missingRefs` shape assertion mismatches (strings vs objects).

- [ ] **Step 3: Implement `MissingRef`, the `missingRefs` return change, and `refsMessage` in `engine/src/needs.ts`**

Each `missing.push(...)` / early `return [...]` wraps its existing string as `{ kind, line }` per the table. `refsMessage` partitions by kind and appends the matching suffix. `episodeNeeds` at :177 already reads `.length` — leave it.

- [ ] **Step 4: Point the `refs-ready` guard at `refsMessage`**

In `engine/src/pipelines/episode.ts:354-357` the check becomes: `missing.length === 0` → unchanged pass; else `{ pass: false, message: refsMessage(missing) }` (import `refsMessage` beside the existing `missingRefs` import). The existing pipeline test at `engine/test/episode-pipeline.test.ts:583` matches `/^NEEDS_REFS: Vale: no entry in Canon\/cast.json/` — a voice-kind-only fixture, so it stays green; read it and confirm rather than assume.

- [ ] **Step 5: Run the engine suite and typecheck**

Run (from `engine/`): `npm test && npm run typecheck`
Expected: PASS, no failures. If any other engine test consumed `missingRefs`'s strings directly, fix it to `.line` — the wording did not change.

- [ ] **Step 6: Rebuild the engine so the console workspaces see the new shape**

Run (from `engine/`): `npm run build`
Expected: clean tsc exit. (Console tests resolve `@showrunner/engine` from `dist/`.)

- [ ] **Step 7: Commit**

```bash
git add engine/src/needs.ts engine/src/pipelines/episode.ts engine/test/needs.test.ts
git commit -m "feat: missingRefs classifies each failure as voice or file and the refs-ready remedy splits by kind"
```

### Task 2: The console carries the classification and the Board links to Casting

**Files:**
- Modify: `console/shared/types.ts:148-150` (`EpisodeRow.needs`), `console/shared/types.ts:169-171` (the `lastEventAt` comment)
- Modify: `console/src/pages/Board.tsx:93-103` (`needsLines`) and the row template at :226-230
- Test: `console/test/client/board-page.test.tsx`

**Interfaces:**
- Consumes: the engine's `MissingRef` shape from Task 1 (structurally, not by import — see below).
- Produces: `EpisodeRow.needs.refsMissing: { kind: "voice" | "file"; line: string }[]` — every later task reads this shape.
- Produces: `needsLines(row: EpisodeRow, episodesDir: string): { line: string; castingLink: boolean }[]` (stays private to Board.tsx).

`shared/types.ts` declares the shape inline (`{ kind: "voice" | "file"; line: string }[]`) rather than importing the engine type, matching the file's existing practice (stages and statuses are plain strings there); its comment names `MissingRef` (`engine/src/needs.ts`) as the shape it mirrors. The server side needs no code change: `console/server/episodes.ts:47` passes the engine's entries through, and the three empty-list constructions (`server/episodes.ts:129`, `server/app.ts:494`, fixtures) are shape-compatible as `[]`.

- [ ] **Step 1: Write the failing Board tests**

In `console/test/client/board-page.test.tsx`, following the file's existing fetch-mock pattern, add:

```ts
it("links the references line to casting when a voice-kind entry exists", ...)
// row fixture: needs.refsMissing = [{ kind: "voice", line: "Vale: no voice in Canon/cast.json (key vale)" }]
// assert: the rendered line contains "references missing: Vale: no voice in Canon/cast.json (key vale)"
// and a link with text "open casting" whose href ends "/casting"

it("does not link the references line when every entry is file-kind", ...)
// row fixture: needs.refsMissing = [{ kind: "file", line: "Vale: voice WAV missing at Production/voice-refs/vale.wav (Canon/cast.json key vale)" }]
// assert: the line renders, and no "open casting" link is in the document
```

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/client/board-page.test.tsx`
Expected: FAIL — fixtures don't typecheck against the old `string[]` yet at runtime the join prints `[object Object]`; no link exists.

- [ ] **Step 3: Change the type, the comment, and `needsLines`**

- `types.ts:150`: `refsMissing` becomes the new shape (comment update included).
- `types.ts:169-171`: the comment drops `sorts and` — the Board colours by `lastEventAt` only; id order is the deliberate order.
- `needsLines` returns `{ line, castingLink }[]`: premise and images lines carry `castingLink: false`; the references line joins `row.needs.refsMissing.map((m) => m.line).join("; ")` and carries `castingLink: row.needs.refsMissing.some((m) => m.kind === "voice")`.
- The row template renders each entry's `line`, then — only when `castingLink` — a trailing `<Link to={showHref(showKey, "/casting")}>open casting</Link>` after the line text (separator: ` — `).

- [ ] **Step 4: Run the tests to verify they pass, then the whole console suite and typecheck**

Run (from `console/`): `npx vitest run test/client/board-page.test.tsx` → PASS
Run (from `console/`): `npm test && npm run typecheck`
Expected: PASS. The suite's existing fixtures hold `refsMissing: []` only (verified by grep), so no other fixture edits should be needed; if one surfaces, update it with the shape, keeping its line strings.

- [ ] **Step 5: Commit**

```bash
git add console/shared/types.ts console/src/pages/Board.tsx console/test/client/board-page.test.tsx
git commit -m "feat: the board's references line links to casting only when casting can fix it"
```

### Task 3: The Casting landing closes the loop back to the parked run

**Files:**
- Modify: `console/src/pages/Casting.tsx` (whole file is 38 lines)
- Test: `console/test/client/casting-page.test.tsx`

**Interfaces:**
- Consumes: `EpisodeRow.needs.refsMissing: { kind, line }[]` (Task 2), `useConsole().rows` (`console/src/api.ts` — the landing sits under `ShowShell`, so rows are already fetched), `showHref(key, path?)` from `api.ts`.

Behavior to build, all in `Casting.tsx`:

1. **Loading line:** while the needs fetch is in flight (`needs.data === null && needs.loading`), render `<p className="quiet">reading the cast…</p>` — the Board's "reading the show…" pattern.
2. **Empty state gains the way out:** the existing sentence `casting is clear: every speaking character has a filed voice.` is followed by a `<Link>` with text `back to the board` pointing at `showHref(showKey)`.
3. **Parked section:** after the needs section, a section with heading `parked on references`, one entry per row from `useConsole().rows` where `row.failed?.stepId === "refs-ready"` **or** `row.needs.refsMissing.some((m) => m.kind === "file")`. Each entry renders: the episode id in `mono`; the row's file-kind lines only (`refsMissing.filter((m) => m.kind === "file")`); and — when `row.runId !== undefined` — a `<Link>` with text `open the run` to `showHref(showKey, "/episodes/" + row.id + "/runs/" + row.runId)`. A row whose `failed?.stepId === "refs-ready"` and whose `refsMissing` is empty gets the line `every reference is in place — open the run and resume it.` in place of file lines. The section renders only when it has entries, and independently of whether the needs list is empty.
4. **Sweep items for this file:** the outer `<main className="casting">` becomes `<div className="casting">` (`console.css`'s `.casting` selectors are class-bound, nothing restyles), and the script `<a href>` at :31 gains `target="_blank" rel="noopener"`.

- [ ] **Step 1: Write the failing tests**

In `console/test/client/casting-page.test.tsx` (the landing's existing tests show the mock pattern; the landing needs a `ConsoleContext` with `rows` — follow how board tests provide it, or mount under the same provider the file already uses):

```ts
it("shows reading the cast… while the needs fetch is in flight", ...)
it("links back to the board from the clear state", ...)       // href = /shows/<key>, text "back to the board"
it("lists a run parked on file-kind references with its file lines only and the run link", ...)
// row: failed = { stepId: "refs-ready", error: "NEEDS_REFS: …" }, runId: "r1",
//      needs.refsMissing = [{ kind: "voice", line: "Mara: no voice in …" },
//                           { kind: "file", line: "Vale: voice WAV missing at …" }]
// assert: "parked on references" heading, the file line listed, the voice line NOT listed
//         (casting fixes it — it lives in the needs list), link "open the run" → /shows/<key>/episodes/<id>/runs/r1
it("tells a refs-ready run with clear references to resume", ...)
// row: failed = { stepId: "refs-ready", … }, refsMissing: [] →
// assert: "every reference is in place — open the run and resume it."
it("keeps voice-kind-only rows out of the parked section", ...)
// row: no failed, refsMissing = [{ kind: "voice", … }] → no "parked on references" heading
it("opens the script in a new tab", ...)                      // the script link has target="_blank"
```

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/client/casting-page.test.tsx`
Expected: FAIL on each new test; existing tests still pass.

- [ ] **Step 3: Implement the four behaviors in `Casting.tsx`**

- [ ] **Step 4: Run the file, then the suite**

Run (from `console/`): `npx vitest run test/client/casting-page.test.tsx` → PASS
Run (from `console/`): `npm test && npm run typecheck` → PASS

- [ ] **Step 5: Commit**

```bash
git add console/src/pages/Casting.tsx console/test/client/casting-page.test.tsx
git commit -m "feat: the casting landing names the runs parked on references and links back to them"
```

### Task 4: `attentionRow`, the `titleFor` refactor, and the clipped failed chip

**Files:**
- Modify: `console/src/projections.ts` (`clip` beside `firstLine` at :110; `attentionRow` above `titleFor` at :568; `titleFor` body)
- Modify: `console/src/pages/Board.tsx:70-74` (`statusChip`'s failed arm)
- Test: `console/test/client/projections.test.ts`, `console/test/client/doc-title.test.ts`, `console/test/client/board-page.test.tsx`

**Interfaces:**
- Produces: `export function clip(text: string, limit: number): string` — unchanged when `text.length <= limit`; otherwise exactly `limit` characters ending `…` (the ellipsis counts against the limit).
- Produces: `export function attentionRow(rows: EpisodeRow[]): EpisodeRow | undefined` — the first of: a `waiting` row; a `failed` or `crashed` row; a row where `waitingNote(r) !== undefined`; a `running` row; `undefined` otherwise. Task 5 consumes it.
- `titleFor`'s signature and output are unchanged.

- [ ] **Step 1: Write the failing projection tests**

In `console/test/client/projections.test.ts` (reuse its row-fixture helper):

```ts
describe("clip", () => {
  it("returns short text unchanged", ...)            // clip("abc", 120) === "abc"
  it("returns text at the limit unchanged", ...)     // "x".repeat(120) unchanged
  it("clips over-limit text to the limit with an ellipsis", ...)
  // clip("x".repeat(121), 120) has length 120 and ends with "…"
});
describe("attentionRow", () => {
  it("returns undefined for completed, archived and none rows", ...)
  it("prefers waiting over failed over usage-limited over running", ...)
  // rows [running, limited(running+waitingNote), failed, waiting] in any order → the waiting row;
  // without waiting → the failed row; without failed → the limited row; without limited → the running row
});
```

In `console/test/client/doc-title.test.ts`, add (if absent) one case: a show whose only row is archived titles idle.

In `console/test/client/board-page.test.tsx`, add: a failed row whose `failed.error` first line is 200 chars renders a chip whose text ends `…` and whose error clause is 120 characters.

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/client/projections.test.ts test/client/doc-title.test.ts test/client/board-page.test.tsx`
Expected: FAIL — `clip` and `attentionRow` are not exported; the chip carries the full error.

- [ ] **Step 3: Implement `clip` and `attentionRow` in `projections.ts`, refactor `titleFor`, clip the chip**

- `titleFor` keeps its `readOnly || rows === null` idle guard, then: `const row = attentionRow(rows); if (row === undefined) return idle;` and branches on that one row's own fields in the same precedence — `status === "waiting"` → `⏸` form; `failed`/`crashed` → `⚠` form; `waitingNote(row) !== undefined` → `⏳` form; `running` → `●` form — producing byte-identical strings to today (the find-order and the branch-order agree: a running row with a `waitingNote` is picked by the third find and rendered by the third branch).
- `statusChip`'s failed arm becomes `failed · ${row.failed.stepId} — ${clip(firstLine(row.failed.error), 120)}` (import `clip` beside the existing `firstLine` import).

- [ ] **Step 4: Run the three files, then the suite**

Run (from `console/`): `npx vitest run test/client/projections.test.ts test/client/doc-title.test.ts test/client/board-page.test.tsx` → PASS, including every pre-existing `titleFor` case untouched.
Run (from `console/`): `npm test && npm run typecheck` → PASS

- [ ] **Step 5: Commit**

```bash
git add console/src/projections.ts console/src/pages/Board.tsx console/test/client/projections.test.ts console/test/client/doc-title.test.ts console/test/client/board-page.test.tsx
git commit -m "feat: one attention picker behind the tab title, and the failed chip clips at 120 characters"
```

### Task 5: The Shows page says which show needs you

**Files:**
- Modify: `console/src/pages/Shows.tsx` (a `ShowSituation` component in this file, rendered per writable row)
- Test: Create `console/test/client/shows-page.test.tsx`

**Interfaces:**
- Consumes: `attentionRow` (Task 4), `runSituation` and `useNow`-driven rendering (`console/src/projections.ts` / `api.ts`), `SituationLine` (`console/src/components/SituationLine.tsx`), `useApi<EpisodeRow[]>`, `useSSE`, `useCoalesced`, `showPath` (`console/src/api.ts`).

The component (hooks cannot sit in a loop, so one component instance per show row):

```tsx
function ShowSituation({ showKey }: { showKey: string })
```

- Fetches `useApi<EpisodeRow[]>(showPath(showKey, "/episodes"))`.
- Refetches on SSE notices, the `ShowShell` filter (App.tsx:142-156) simplified to this page's need: `message.type` is `"episodes"` or `"run"` **and** `message.show === showKey` → a `useCoalesced(..., 250)` refetch.
- Renders, in order of precedence: while loading with no data, nothing; on error, `<p className="quiet">could not read the episodes: {error}</p>` — never silence; with rows, `attentionRow(rows)` → when a row, the episode id in `mono` followed by `<SituationLine situation={runSituation(row, now)} status={row.status} />` (`now` from `useNow()`); when none, `<p className="quiet">nothing needs you.</p>`.
- The parent renders it only for writable shows: `{!show.readOnly && <ShowSituation showKey={show.key} />}` inside the row's first `<div>`, under the quiet mono dirs line. Read-only shows get no line (the `titleFor` ruling: every form is a claim about something the reader can do here). Exact wrapper markup matches the neighbouring patterns.

- [ ] **Step 1: Write the failing tests in a new `console/test/client/shows-page.test.tsx`**

First line: `// @vitest-environment jsdom` (ruling H-10). Model the fetch mocking on `board-page.test.tsx` — the page needs `/api/shows` and per-show `/api/shows/<key>/episodes` answers.

```ts
it("names the waiting episode on a writable show's row", ...)
// one writable show; episodes answer holds a waiting row (openGate stepId "script-gate")
// assert: the row shows the episode id and the situation line's needs-you sentence

it("says nothing needs you when every row is quiet", ...)
// episodes answer: one completed row → text "nothing needs you."

it("renders no situation line for a read-only show", ...)
// readOnly show → neither "nothing needs you." nor any situation sentence in its row

it("says the episodes could not be read instead of going silent", ...)
// episodes route answers 500 → text matches /could not read the episodes:/
```

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/client/shows-page.test.tsx`
Expected: FAIL — no situation markup exists on the page.

- [ ] **Step 3: Implement `ShowSituation` and mount it per writable row**

- [ ] **Step 4: Run the file, then the suite**

Run (from `console/`): `npx vitest run test/client/shows-page.test.tsx` → PASS
Run (from `console/`): `npm test && npm run typecheck` → PASS

- [ ] **Step 5: Commit**

```bash
git add console/src/pages/Shows.tsx console/test/client/shows-page.test.tsx
git commit -m "feat: each writable show on the front door carries the board's own situation line"
```

### Task 6: The takes route says whether the slug has a filed voice

**Files:**
- Modify: `console/server/casting.ts` (new `slugFiled` after `castingNeeds`), `console/server/app.ts:1057-1065` (the takes route)
- Test: `console/test/casting.test.ts`

**Interfaces:**
- Consumes: `loadCastIndex`, `slugName`, `voiceReady` from `@showrunner/engine` (already imported in `casting.ts`).
- Produces: `export async function slugFiled(ctx: ShowContext, slug: string): Promise<boolean>`; the `GET /api/shows/:show/casting/:slug/takes` response gains `filed: boolean`. Task 7 consumes the flag.

`slugFiled`: load the cast index; `undefined` (no index) → `false`; the entry is `index.cast[slug] ?? index.cast["the-" + slug] ??` the first entry whose `slugName(entry.name)` equals the slug; return whether an entry was found **and** `voiceReady` accepts it. (This mirrors `castKey`'s reachability but starts from a slug rather than a display name — the three lookups are the spec's, pinned by the tests.)

- [ ] **Step 1: Write the failing server tests**

In `console/test/casting.test.ts`, following the file's existing temp-show fixture pattern:

```ts
describe("slugFiled", () => {
  it("is true for a LOCKED seat under the exact slug", ...)
  it("is true for a LOCKED seat under the the- prefix", ...)      // cast["the-warden"], slug "warden"
  it("is true for a LOCKED seat found by its name's slug", ...)   // key "pim", entry name "Dock Hand Pim", slug "dock-hand-pim"
  it("is false for a seat that is not LOCKED", ...)               // status "CANDIDATE"
  it("is false for a slug with no entry and for a show with no index", ...)
});
it("the takes route carries filed", ...)
// GET <base>/<slug>/takes → body.filed === true for the LOCKED seat, false for an unknown slug
```

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/casting.test.ts`
Expected: FAIL — `slugFiled` is not exported; the route body has no `filed`.

- [ ] **Step 3: Implement `slugFiled` and add `filed: await slugFiled(ctx, slug)` to the takes route's JSON**

- [ ] **Step 4: Run the file, then the suite**

Run (from `console/`): `npx vitest run test/casting.test.ts` → PASS
Run (from `console/`): `npm test && npm run typecheck` → PASS

- [ ] **Step 5: Commit**

```bash
git add console/server/casting.ts console/server/app.ts console/test/casting.test.ts
git commit -m "feat: the takes panel says whether the slug names a filed voice"
```

### Task 7: The character screen — spend copy, the three-state address, and the sweep

**Files:**
- Modify: `console/src/pages/CastingCharacter.tsx`
- Test: `console/test/client/casting-page.test.tsx`

**Interfaces:**
- Consumes: `filed: boolean` on the takes panel (Task 6 — add it to the local `Panel` interface), `readOnlyLine` from `console/src/projections.ts`, `useConsole().readOnly` (already provided by `ShowShell`).

Five changes, one file:

1. **The spend line (item 4).** At the top of the `casting-voices` section, rendered whenever any voice row is on screen (`auditioned.length > 0 || searchRows.length > 0`), one `<p className="quiet">` with this exact copy:

   > each audition is one billed ElevenLabs render; casting bills one more, the calibration take. nothing retries itself — a failed job waits for your click.

2. **The three-state address (item 7).** Replace the `alreadyCast` early return. With `needs.data !== null && need === null`:
   - `panel.data === null` → render only the `◂ casting` link and the `<h1>` (no claim before both fetches have landed);
   - `panel.data.filed` → today's filed screen: `this character has a filed voice.`;
   - `!panel.data.filed` → the `◂ casting` link above, the `<h1>`, and `<p className="quiet">no character by this name is awaiting a voice — check the address against the casting list.</p>`.
   `alreadyCast` (which keys the draft-removal effect at :130-132 and `auditionReady`) becomes `needs.data !== null && need === null && panel.data?.filed === true`.
3. **Read-only (item 9, ruling H-03).** `const { show, canAct, readOnly } = useConsole();` — when `readOnly`, render `<p className="action-reason">{readOnlyLine(showKey, "no audition or cast is started here")}</p>` under the `<h1>`. The audition buttons (idle and failed arms) and the cast button render only when `canAct`; the helper hints beside them (`paste the audition lines above first`, `write the delivery direction above first`) render only when their button does. Previews, takes audio and the search form stay — reading is what a read-only show offers.
4. **Script link (item 9).** The `<a href>` at :269 gains `target="_blank" rel="noopener"`.
5. **One `<main>` per page (item 9).** Both `<main className="casting">` returns (:196 and :262) become `<div className="casting">`.

- [ ] **Step 1: Write the failing tests in `console/test/client/casting-page.test.tsx`**

The file's existing character-screen tests show the mock pattern (needs + takes-panel fetches); panel mocks gain `filed`.

```ts
it("names the spend above the voice rows", ...)
// a panel with one shortlist voice → the exact spend copy renders once
it("stays quiet about spend when no voice row is on screen", ...)
it("says filed only when the server says filed", ...)
// slug absent from needs, panel.filed = true → "this character has a filed voice."
it("tells a bad address to check the casting list", ...)
// slug absent from needs, panel.filed = false →
// "no character by this name is awaiting a voice — check the address against the casting list."
// and the ◂ casting link is present
it("makes no claim before the panel has landed", ...)
// slug absent from needs, takes fetch unresolved → neither the filed nor the unknown sentence
it("renders the read-only line and no audition or cast button on a read-only show", ...)
// show.readOnly = true → the readOnlyLine text appears; no "audition this voice" button, no "Cast as" button
it("opens the character screen's script link in a new tab", ...)
```

- [ ] **Step 2: Run to verify they fail**

Run (from `console/`): `npx vitest run test/client/casting-page.test.tsx`
Expected: FAIL on each new test (the old filed-claim test — if one asserts the current `alreadyCast` behavior without a `filed` mock — fails too; update it to mock `filed: true`).

- [ ] **Step 3: Implement the five changes**

- [ ] **Step 4: Run the file, then the suite**

Run (from `console/`): `npx vitest run test/client/casting-page.test.tsx` → PASS
Run (from `console/`): `npm test && npm run typecheck` → PASS

- [ ] **Step 5: Run both suites end to end**

Run: `cd engine && npm test && cd ../console && npm test`
Expected: both suites fully green.

- [ ] **Step 6: Commit**

```bash
git add console/src/pages/CastingCharacter.tsx console/test/client/casting-page.test.tsx
git commit -m "feat: the character screen names the spend, answers bad addresses honestly, and keeps read-only rules"
```
