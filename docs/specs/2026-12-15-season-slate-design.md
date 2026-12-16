# Season slate → episode creator (design)

Status: APPROVED by Ryan 2026-12-15 ("write the plan").

## Intent

Close the gap Ryan named on 2026-12-15: the season plan (`Canon/season-2.md`
§The slate) and the console's episode creator are strangers, so every new
episode means hand-ferrying a concept from the slate into the premise box.
The console should surface the slate's unproduced rows and let one become a
new episode's starting point. This is the read path only: it exists so Ryan
can finish season 2 with less friction.

## Governing principle (Ryan, 2026-12-15)

**The slate stays an author-facing launching pad. The console adapts to the
slate; the slate never has to adapt to the console.** The parser is lenient:
a row it cannot read is simply not offered (with a quiet "couldn't read row
N" note in the payload), and nothing in the console ever complains about the
season file's format.

## Goals

- The Board shows, under the episode rows, each slate row that has no
  `Episodes/<id>/` directory yet: id, working title, RULED/DRAFT status, and
  that a concept is available (word count). Not the concept text itself.
- The New Episode form gains a "from the slate" picker. Choosing a row
  prefills the id field and drops the row's full "Job of the episode" text
  into the premise textarea, editable before submit.
- A Board-strip "create" affordance opens the form already prefilled.

## Non-goals

- The season-shaper authoring tool (how a season plan gets written). Punted
  by Ryan on 2026-12-15; this design must not constrain it beyond what the
  parser already reads.
- Editing the slate from the console.
- Any new write route. The existing `POST /api/shows/:show/episodes` with
  its `wx` never-overwrite behavior is untouched.
- Refusing DRAFT rows. A DRAFT pick shows a non-blocking note quoting the
  slate's own legend ("pending an episode-by-episode walkthrough") and
  nothing more.

## Anti-goals

- The console making format demands of `Canon/season-*.md`.
- A slate edit silently changing an episode already in flight.

## Approaches considered

- **Premise as pointer to the slate row** — rejected: the premise guard and
  the outline writer treat `premise.md` as the authoritative idea; a pointer
  adds indirection and lets later slate edits mutate an in-flight episode.
- **Premise as snapshot copy (chosen)** — picking a row copies its concept
  into the premise textarea; `premise.md` is frozen at creation time. Nothing
  is lost: the outline agent already reads the whole season file via the
  canon spine (`engine/src/pipelines/episode.ts:97`).
- **Board display only, no picker** — rejected as half the gap: the ferrying
  is the friction.

## The decided parts

- **Route:** `GET /api/shows/:show/slate` → `{rows: [{id, title, status,
  concept, words}], notes: [string]}`. Server-side only; a new
  `console/server/slate.ts` mounted beside the casting routes.
- **Parsing:** scan `Canon/season-*.md` for a `## The slate` section; each
  table row is one line. Episode number column + the file's season number
  derive the id (`season-2.md` row 4 → `s02e04`). Status is the RULED/DRAFT
  token; the working title is the first bold-quoted span in the Job cell;
  the concept is the whole Job cell. A row that does not yield an id goes to
  `notes`, never an error.
- **Filtering:** only rows whose derived id has no `Episodes/<id>/`
  directory are returned. (Season 1's rows all have directories, so nothing
  old surfaces.)
- **Board strip:** one line per returned row —
  `s02e04 — "The Parts We Don't Use" — DRAFT — concept ready (210 words) [create]`.
- **Picker:** a select in `NewEpisode.tsx` listing the same rows; choosing
  one prefills id + premise; "blank" remains the default; everything stays
  editable before submit.

## Left to the builder

- Exact title-extraction regex and its fallbacks (a row with no bold-quoted
  span gets `(untitled)`, never a skip).
- UI layout and CSS within the console's existing conventions.
- Test fixtures: synthetic slate files in the harbor-lights fixture style —
  never Dead Light's own prose.
