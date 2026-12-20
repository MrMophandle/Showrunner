# Console flow seams — design (2026-12-19)

**Intent.** The 2026-12-19 UX review of the console's overall flow found that the screens are
sound but the seams between them are not: remedy copy that can send the operator to a page that
contradicts it, a casting loop that closes only through the operator's memory, a front door that
answers "where am I" but never "what needs me", billed clicks that never say so, and a short list
of consistency gaps. This design covers the review's items 1, 2, 3, 4, 7, 8 and 9 (its numbering,
kept for traceability). Items 5 and 6 — moving the gate-layout fork server-side and deriving the
warnings heading — are deliberately excluded: both wait for their natural trigger, a second gate
exception.

**Who it serves.** One operator (Ryan) who reads cold: he leaves for hours or days and
reconstructs where things stand from the screen alone. Every change below is judged by that
reading.

## Goals

- Every remedy sentence the console or the engine prints names a fix that actually fixes the
  failure it is printed for.
- The voice-casting loop (blocked run → Casting → cast → back to the run → Resume) is walkable by
  links alone, with no step carried in the operator's memory.
- The Shows page answers "which show needs me" without opening each board.
- A click that spends money says so before it is clicked.
- The casting screens keep the conventions the rest of the console already keeps (read-only
  explanation lines, loading lines, no false statements on bad addresses).

## Non-goals

- No change to which steps run, what any gate does, or what any step produces. The engine change
  is confined to `missingRefs`'s return shape and the `refs-ready` guard's message text.
- No Board re-sort (episode-id order stands; the stale comment is corrected instead).
- No change to the Gate page (review items 5 and 6 are out).
- The duplication between the Board's failed chip and the failed situation line is not
  relitigated here; the chip is truncated, nothing more.

## Anti-goals

- A remedy sentence that is vaguer than the one it replaces ("fix the references") would be a
  regression even though it is never wrong. Each class keeps a sentence as pointed as today's.
- A front-door summary that invents a sixth situation vocabulary. The Shows line reuses the
  Board's five subjects or it does not ship.

## Constraints

- UI copy stays in the console's plain register: full sentences describing the thing, lowercase
  on the casting screens where that is the established voice, no pattern names.
- Ruling 2026-10-15 (one situation vocabulary, one claim once) and ruling H-03 (a read-only show
  renders an explanation line, never a button that will be refused) bind every screen touched.
- `EpisodeRow` stays the one shape a Board row needs with no run open; new facts ride existing
  fetches where one exists.
- TDD throughout; the `refsMissing` shape change updates every fixture that holds one.

---

## Item 1 — the `refs-ready` remedy splits by failure class

**The defect.** `engine/src/pipelines/episode.ts:356` appends one remedy — "cast voices from the
console's Casting page" — to every reference failure, but `missingRefs`
(`engine/src/needs.ts:109`) reports eight classes and the Casting page fixes only three. The
sharpest wrong case: a LOCKED cloned seat whose reference WAV is missing parks the run, and the
Casting page deliberately excludes it (`console/server/casting.ts:44`), so the operator follows
the sentence to a page that says "casting is clear".

**The change.** `missingRefs` returns structured entries instead of bare strings:

```ts
/** One missing reference: `line` is the operator-facing sentence (unchanged wording), `kind`
 *  says where the fix lives. "voice" is fixable on the console's Casting page — exactly the
 *  entries `castingNeeds` (console/server/casting.ts) will list. "file" is fixed by editing the
 *  file the line names. The two must stay in step: a "voice" entry the Casting page would not
 *  list recreates the misdirection this type exists to prevent. */
export interface MissingRef { kind: "voice" | "file"; line: string }
export async function missingRefs(...): Promise<MissingRef[]>
```

Kind per class (lines keep today's wording verbatim):

| needs.ts line | class | kind |
|---|---|---|
| :115 | no readable `## Cast` section | file |
| :119 | no cast index at all | file |
| :122 | cast line not in the `- <Name> (<tags>)` grammar | file |
| :130 | tags name none of recurring, guest, location | file |
| :135 | no entry in cast.json | voice for a speaking subject; file otherwise (castingNeeds lists only speakers) |
| :140 | no voice in cast.json | voice |
| :141 | voice not LOCKED | voice |
| :146 | voice WAV missing on disk | file |

The `refs-ready` guard composes its message from the kinds present:

- only voice entries: `NEEDS_REFS: <lines joined "; "> — cast voices from the console's Casting page`
- only file entries: `NEEDS_REFS: <lines> — each item names the file to fix`
- both: `NEEDS_REFS: <lines> — cast voices from the console's Casting page; the rest name the files to fix`

**Ripple (the whole of it).** `episodeNeeds` (needs.ts:177) tests `.length` — unchanged.
`readNeeds` (console/server/episodes.ts:47) passes the entries through, so
`EpisodeRow.needs.refsMissing` becomes `MissingRef[]` (console/shared/types.ts:150); the two
empty-list constructions (console/server/episodes.ts:129, console/server/app.ts:494) are
shape-compatible as `[]`. The Board's needs line joins `.line` (Board.tsx:100). Engine and
console test fixtures update with the shape.

## Item 2 — the casting loop closes with links

**Board → Casting.** The Board's references-missing line (`needsLines`,
`console/src/pages/Board.tsx:97`) gains a trailing link to `/shows/:show/casting`, rendered only
when at least one entry's kind is "voice" — a file-kind-only failure must not link there (that is
item 1's disease). `needsLines` returns `{ line: string; castingLink: boolean }[]` (premise and
images lines carry `castingLink: false`) and the row template renders the link after the line.

**Casting → the parked run.** The Casting landing (`console/src/pages/Casting.tsx`) reads the
Board rows it already has access to (`useConsole().rows` — the landing sits under `ShowShell`, so
this is no new fetch) and renders a section **parked on references** after the needs list, one
entry per episode where `row.failed?.stepId === "refs-ready"` or any `refsMissing` entry has kind
"file". Each entry: the episode id, its file-kind lines (the problems casting cannot fix), and —
when the row has a `runId` — the link **open the run**. An episode failed at `refs-ready` whose
`refsMissing` is empty gets the line "every reference is in place — open the run and resume it."
in place of file lines: that is the state right after the last voice is cast, and it is the link
back the review found missing.

The empty state keeps its sentence and gains the way out: "casting is clear: every speaking
character has a filed voice." followed by a link **back to the board**. The section renders
whether or not the needs list is empty (a show can have castable needs and a file-parked episode
at once).

## Item 3 — the Shows page says which show needs you

Each writable show row on `/` (`console/src/pages/Shows.tsx`) gains one situation line derived
from that show's episodes, in the Board's own vocabulary. Read-only shows get no line — the same
ruling that keeps their tab title idle (`titleFor`, projections.ts:571): every form is a claim
about something the reader can do here, and a read-only show offers none of them.

**Mechanism.**

- `projections.ts` gains `attentionRow(rows: EpisodeRow[]): EpisodeRow | undefined` — the first
  of: a `waiting` row, a `failed` or `crashed` row, a row with a usage-limit `waitingNote`, a
  `running` row; undefined otherwise. `titleFor` is refactored to pick its row with it and branch
  on that row's own fields, so the tab and the front door cannot rank differently.
- A child component (one per show row — hooks cannot sit in a loop) fetches
  `/api/shows/<key>/episodes` with `useApi` and renders: the episode id in `mono`, then
  `<SituationLine situation={runSituation(row, now)} status={row.status} />` for the attention
  row; the quiet line "nothing needs you." when there is none; the quiet line
  "could not read the episodes: <error>" on error — never silence. While loading, nothing.
- The component refetches on `episodes`/`run` SSE notices whose `show` matches, coalesced, the
  same filter `ShowShell` uses (App.tsx:142) — the front door is a page left open, and the live
  dot promises it updates.

**Cost accepted:** one `/episodes` GET per writable show on the front door, each the same
projection the Board runs. With the machine's current two shows this is noise; a console holding
twenty shows would want a summary endpoint instead, and that is the point to build one.

## Item 4 — the casting screens name the spend

`CastingCharacter.tsx` renders one quiet line at the top of the voice-rows section, whenever any
voice row is on screen:

> each audition is one billed ElevenLabs render; casting bills one more, the calibration take.
> nothing retries itself — a failed job waits for your click.

Exact copy as above (lowercase: the screen's established voice). The facts are already true in
code (`console/server/casting.ts:168-171`, `audition.py` semantics); this puts them where the
buttons are.

## Item 7 — a bad casting address stops asserting a filed voice

**The defect.** `alreadyCast` (`CastingCharacter.tsx:85`) is "needs loaded and this slug not
among them", so a typo or stale bookmark renders "this character has a filed voice." — a false
statement delivered confidently.

**The change.** The takes-panel route (`console/server/app.ts:1057`) gains `filed: boolean`,
computed by a new `slugFiled(ctx, slug)` in `console/server/casting.ts`: the cast index holds an
entry reachable as `cast[slug]`, `cast["the-" + slug]`, or any entry whose `slugName(name)`
equals the slug, and `voiceReady` accepts it. The page then distinguishes three states once both
fetches have landed:

- slug in the needs list → the flow, as today;
- not in the needs list and `filed` → "this character has a filed voice." (today's copy);
- not in the needs list and not `filed` → "no character by this name is awaiting a voice — check
  the address against the casting list." with the existing "◂ casting" link above it.

## Item 8 — the failed chip stops growing without bound

`statusChip`'s failed arm (`console/src/pages/Board.tsx:73`) clips the error clause to **120
characters** with a trailing `…` (a `clip(text, n)` helper beside `firstLine` in
`projections.ts`). The full first line still reaches the operator through the row's situation
line (`runSituation`, projections.ts:482) and the needs list; the chip is a colour and a pointer,
not the carrier.

## Item 9 — consistency sweep

- **Read-only casting screen.** `CastingCharacter` renders
  `readOnlyLine(showKey, "no audition or cast is started here")` in an `action-reason` line under
  the heading when the show is read-only, and the audition/cast buttons render only when `canAct`
  — a line in place of a refused button, per ruling H-03. The landing has no actions and needs no
  line.
- **Casting landing loading state.** "reading the cast…" (quiet) while the needs fetch is in
  flight, matching the Board's "reading the show…" and the Shows page's "reading the registry…".
- **Script links keep the app open.** The raw `<a href>` script links (`Casting.tsx:31`,
  `CastingCharacter.tsx:269`) gain `target="_blank" rel="noopener"`: the file route serves plain
  text, and navigating the SPA to it loses the page state the operator was in. (An in-app
  markdown reader for episode files is a bigger piece than this sweep; the new tab is the honest
  small fix.)
- **One `<main>` per page.** The casting pages render `<div className="casting">` instead of a
  `<main>` nested inside the shell's `<main>` (App.tsx:185). `console.css`'s `.casting` selectors
  are class-bound (console.css:718-719), so nothing restyles.
- **The stale sort comment.** `EpisodeRow.lastEventAt`'s comment (console/shared/types.ts:169-171)
  claims the Board "sorts and colours by" it; the Board colours only (`quietRow` amber). The
  comment drops "sorts and" — id order is the deliberate, legible order for a season.

---

## Approaches considered

**Item 1 — where the failure classes live.** (a) Classify in the engine, carry `kind` on the
wire — chosen: `missingRefs` is the one place every class is born, and the console's Casting
page already encodes the same boundary in `castingNeeds`, so the type pins the two together.
(b) Keep strings and pattern-match them in the console — rejected: two parsers of one sentence
drift, and the guard's own message (the engine side) still needs the split. (c) Console-only
copy change — rejected: the misdirecting sentence is printed by the engine.

**Item 3 — where the front-door summary comes from.** (a) Client fetches each show's existing
`/episodes` route and reuses the Board's projections — chosen: no new server surface, one
derivation of "what needs you", honest cost at two shows. (b) A per-show summary endpoint —
rejected for now: a second deriver of the same answer to maintain; becomes right when the show
count makes (a) heavy. (c) Enrich the registry list response — rejected: couples the registry
read to every show's episode scan, and the SSE `hello` comparison that reuses it would churn.

**Item 7 — who answers "filed or unknown".** (a) The server, with a `filed` flag on the takes
panel — chosen: only the server can read the cast index, and the panel fetch already exists.
(b) The client inferring from the needs list alone — rejected: the needs list's absence is
ambiguous, which is the defect itself.

## What is left to the builder

- Exact placement and classes of new lines within existing markup, matching neighbouring
  patterns on each page.
- Test names and fixtures, under the project's existing suites (engine `needs.test.ts`,
  console server tests, console client page tests). Every behavior named above gets a pin:
  the three guard-message variants, the kind table, the Board link's presence and absence,
  the parked section's three row shapes, the Shows line's precedence and read-only skip,
  `titleFor`'s unchanged output through the refactor, the filed/unknown split, the 120-char
  clip, and each sweep item that has observable behavior.
- `clip`'s exact signature and where the ellipsis counts against the limit.
