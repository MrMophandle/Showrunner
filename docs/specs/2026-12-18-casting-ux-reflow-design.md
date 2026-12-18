# Casting guided flow — UX review

Reviewed 2026-12-18, against the approved design in
`docs/specs/2026-12-18-casting-guided-flow-design.md`. Files read:
`console/src/pages/Casting.tsx`, `console/src/pages/CastingCharacter.tsx`,
`console/src/console.css`, and `console/server/casting.ts` (to verify what the
screen's states mean). All paths below are relative to
`/Users/ryanperkowski/GitHub/Showrunner/.claude/worktrees/elevenlabs-engine-swap/`.

**Verdict: the flow's mechanics are sound; the page's reading order is not.**
The screen asks for the delivery direction before the operator needs it, gives
it the weakest visual weight on the page, and then enforces it two sections and
a variable-length list away, on a dimmed button that states no reason. Every
blocking finding below is one symptom of that inversion. One reflow (final
section) fixes findings 1, 2, 5, 6, and 7 together.

## The diagnostic question: copy, placement, or flow-order?

**The delivery-direction problem is a flow-order problem.** Placement is the
visible symptom, and copy is the cheapest mitigation, but the root is that the
page's top-to-bottom order does not match the order in which the flow consumes
its inputs:

- The pasted audition lines gate the *audition* click
  (`CastingCharacter.tsx:160` requires non-empty `pasted` when the script has
  no lines), so the paste box correctly sits above the search. That part of
  the page is ordered right, and it even explains its own gate inline
  (`CastingCharacter.tsx:245`: "paste the audition lines above first").
- The delivery direction gates only the *cast* click. The server consumes it
  only in `startCast` (`console/server/casting.ts:370`); the render spawn
  (`casting.ts:307-360`) never takes a direction. Yet the direction section
  (`CastingCharacter.tsx:201-205`) sits above the search — before the operator
  has found a single voice — and the button it actually gates
  (`CastingCharacter.tsx:267-273`) sits at the bottom of a list that grows
  with every search, dimmed, with no stated reason.

So the operator's account is exact: at audition time the direction box is
noise he scrolls past; at cast time it is the invisible gate. A copy fix alone
(a reason on the dimmed button) stops the confusion but preserves the
scroll-up; a placement fix alone moves the box but still lets a dimmed button
sit unexplained. The recommendation uses both: move the direction next to the
rows where the cast buttons live, and state the reason on the button itself.

## Findings, ranked by confusion cost

### 1. The dimmed "Cast as Fenn" button states no reason — Blocking-confusion

- **What the operator sees.** Takes appear on a row; beside them a dimmed
  "Cast as Fenn" button (`CastingCharacter.tsx:267-273`, `.btn:disabled`
  opacity 0.45 at `console.css:134`). Nothing near the button says why it is
  dimmed. The button is disabled when `canAct` is false, when a cast is
  already underway, or — the case that bit — when the delivery-direction
  textarea at `CastingCharacter.tsx:204` is empty.
- **What the operator expects.** The same courtesy the audition button already
  extends: `CastingCharacter.tsx:245` renders "paste the audition lines above
  first" next to a dimmed audition button. The pattern exists in this file;
  the cast button simply never got it.
- **Severity.** Blocking-confusion. This is the reported incident.
- **Fix.** Mirror line 245 inside the `ready` block, directly after the
  button at `CastingCharacter.tsx:273`:

  ```tsx
  {direction.trim() === "" && <span className="quiet"> write the delivery direction above first</span>}
  ```

  The direction stays required (constraint honored); the button now names its
  gate in the register the paste hint already uses.

### 2. The direction section sits in the wrong slot with the wrong weight — Blocking-confusion (root cause)

- **What the operator sees.** Reading the page top to bottom on a first visit:
  the script-lines panel (dim `h3`, `console.css:75`), then "delivery
  direction" (dim `h3`), then "search the voice library" (full-strength `h2`,
  `console.css:74`). The one input the page will later refuse to proceed
  without is styled as the quietest section on it. Worse, its textarea
  (`CastingCharacter.tsx:204`) carries no class, so it misses the console's
  shared input styling (`console.css:242-250`) and renders as a bare
  two-row browser default — visually a footnote. The same is true of the
  paste textarea (`CastingCharacter.tsx:197`).
- **What the operator expects.** The inputs needed first come first; the
  input needed last comes near where it is needed; required things look at
  least as important as optional things.
- **Severity.** Blocking-confusion — it manufactures finding 1. The operator
  was trained by the page itself to skip the box.
- **Fix.** Three parts, all in the reflow below: move the direction section
  from its slot above the search (`CastingCharacter.tsx:201-205`) to directly
  above the voice rows section (`CastingCharacter.tsx:230`); promote its
  heading from `h3` to `h2`; give both casting textareas
  `className="auto-textarea"` (already defined, `console.css:549`), which
  brings the sunken background, border, full width, and a five-row minimum.
  The existing sub-line "how the lines should be read — required to cast"
  (`CastingCharacter.tsx:203`) is good plain register and stays.

### 3. The paste flow forgets its lines on reload — Friction

- **What the operator sees.** For a character with no script-attributed lines
  (the Ward Tech case), the operator pastes lines and auditions voices. The
  pasted text lives only in client state (`CastingCharacter.tsx:64`) and in
  `Production/casting/<slug>/lines.txt` on the server
  (`console/server/casting.ts:353-357`). The takes route never reads
  `lines.txt` back — `auditionLines` returns `{ source: "none", lines: [] }`
  whenever extraction finds nothing (`casting.ts:233-241`). So on return
  after a reload the operator finds: takes present on rows, an empty paste
  box, and every idle row's audition button dimmed with "paste the audition
  lines above first" — for lines the server already has.
- **What the operator expects.** The page remembers what the auditions were
  read from. And there is a silent correctness hazard behind the friction:
  every audition click re-sends the box's current text
  (`CastingCharacter.tsx:138-141`) and the server rewrites `lines.txt`
  (`casting.ts:354-357`), so re-pasting slightly different lines makes the
  new takes non-comparable with the old ones, and nothing on screen says so.
- **Severity.** Friction, with a correctness shadow.
- **Fix.** Server: in `auditionLines`, when extraction finds nothing but
  `lines.txt` exists, return its content as a third source, for example
  `{ source: "pasted", lines }`. Client: show those lines the way the script
  panel shows script lines, and prefill the textarea with them when the box
  is empty. Add one quiet line under the paste box: "auditions already
  rendered read the lines pasted at the time; changing the lines changes only
  new auditions." No auto-render is introduced; the operator still clicks.

### 4. Action errors land at the top of the page, far from the click — Friction

- **What the operator sees.** Every audition or cast failure that the POST
  itself returns — a 409 ("this voice is already rendering; it appears below
  when it finishes", `casting.ts:320`), a network error — renders as
  `actError` above the lines panel (`CastingCharacter.tsx:185`). The operator
  who clicked a button on row six, far down the page, sees the row do
  nothing. The explanation is off-screen.
- **What the operator expects.** The consequence of a click appears where the
  click happened. The row-level states already do this well (failed renders
  show their error inside the row, `CastingCharacter.tsx:250-257`; cast
  failures show inside the row, `CastingCharacter.tsx:260`); only the
  POST-refusal path breaks the pattern.
- **Severity.** Friction.
- **Fix.** Record the voice id alongside the message
  (`setActError({ voiceId, message })`) and render the `error-line` inside
  that voice's row, under its button. Keep the page-top slot only for errors
  with no row (for example a failed needs fetch).

### 5. One unlabeled list silently merges auditioned voices and search results — Friction

- **What the operator sees.** The rows section (`CastingCharacter.tsx:230-280`)
  has no heading at all. It lists saved/auditioned voices first, then new
  search results (`CastingCharacter.tsx:150-157`). Two consequences: on a
  return visit, rows appear under the search form before any search — they
  read as results the operator never asked for; and after a search, the new
  candidates append *below* the old rows while nothing near the search button
  reports that results arrived, so a search can look like a no-op.
- **What the operator expects.** Search results appear under the search
  button, and voices he has already spent money on are distinguishable from
  fresh candidates.
- **Severity.** Friction.
- **Fix.** Two quiet `h3` group labels inside the rows section — "auditioned
  voices" over the saved/job/take rows, "search results" over the rest — and
  one count line under the search form, matching the existing zero-case
  string at `CastingCharacter.tsx:227`: "the library returned 12 voices; they
  are listed below." Keep auditioned voices first: at the cast moment those
  rows matter most and (after the reflow) sit nearest the direction box.

### 6. The cast button does not say what a cast does — Friction

- **What the operator sees.** "Cast as Fenn", a primary-styled button. Per
  the spec (`docs/specs/2026-12-18-casting-guided-flow-design.md`, Goals),
  one click writes the seat LOCKED, **deletes the losing auditioned voices
  from the ElevenLabs workspace**, calibrates, and commits — and the page
  offers no recast (the terminal keeps `--force`). None of that is on screen.
- **What the operator expects.** An irreversible, destructive, billed action
  announces itself at the point of action. The deliberate click stays the
  confirmation (no modal, per constraints), but the click should be informed.
- **Severity.** Friction — a mis-aimed cast destroys the other candidates.
- **Fix.** One quiet line inside the `ready` block, above the button
  (insert before `CastingCharacter.tsx:267`): "casting locks this voice in
  and deletes the other auditioned voices." Rows rarely hold more than a few
  ready states at once, so the repetition is cheap.

### 7. During a cast, every other button dims silently — Polish

- **What the operator sees.** While a cast runs, `fileLive` and
  `castingVoice` dim every audition button and every other cast button
  (`CastingCharacter.tsx:160`, `:269`). The only live signal is "casting…"
  on the one row that was clicked, which may be scrolled away.
- **What the operator expects.** A sentence saying the screen is deliberately
  holding still.
- **Severity.** Polish — the state resolves itself within the cast's runtime.
- **Fix.** When `fileLive` is true, render one quiet line at the top of the
  rows section, echoing the server's own refusal copy (`casting.ts:333`):
  "casting is underway; auditions wait until it finishes."

### 8. The free preview player and the billed take players are indistinguishable — Polish

- **What the operator sees.** Every row shows an unlabeled audio player (the
  library's free `preview_url`, `CastingCharacter.tsx:239`); after an
  audition, more unlabeled players appear (the billed takes, named only by a
  mono filename, `CastingCharacter.tsx:261-266`).
- **What the operator expects.** To know which listening is free triage and
  which audio cost money — the free preview is the tool for deciding whether
  to spend at all.
- **Severity.** Polish.
- **Fix.** A quiet label on the free player ("library preview") and one on
  the takes group ("takes in this voice"). Both are descriptions in plain
  grammar.

### 9. A typed direction evaporates on reload — Polish

- **What the operator sees.** The direction lives only in client state
  (`CastingCharacter.tsx:63`). A reload between writing it and casting
  discards it.
- **What the operator expects.** A sentence he wrote for the record to still
  be there.
- **Severity.** Polish — retyping is cheap; nothing is billed.
- **Fix (optional).** Persist the draft per character slug in `localStorage`
  and restore it into the visible textarea on mount. Because the restored
  text sits in the box, the operator reviews it before any cast; nothing
  files automatically.

## What already works, for the record

The row state machine is honest and plain: "waiting to render" and
"rendering…" (`CastingCharacter.tsx:248-249`) read correctly cold; a failed
render shows its error and an "audition again" button that waits for a click
(`CastingCharacter.tsx:250-257`), honoring the never-auto-retry rule; the
stale-console message ("the render died or the console restarted; audition
this voice again", `casting.ts:216`) is exactly the right sentence. Polling
starts and stops itself (`CastingCharacter.tsx:88-92`). The reload-during-a-
render case recovers cleanly. The already-cast screen
(`CastingCharacter.tsx:162-170`) reads correctly on a cold visit. The paste
box explains its own existence (`CastingCharacter.tsx:196`). Read-only mode is
explained by the global chrome chip (`console/src/App.tsx:104`), so dimming on
`canAct` needs no local copy.

## The one coherent reflow

The fixes for findings 1, 2, 5, 6, and 7 compose into a single reordering of
`CastingCharacter.tsx`. The page becomes two phases that match the money:
first everything the audition needs, then everything the cast needs, each
input adjacent to the button it gates.

Final page order, top to bottom:

1. Back link and header — unchanged (`CastingCharacter.tsx:174-181`).
2. Audition lines panel — unchanged slot, because the lines gate the audition
   click. Script lines shown, or the paste box with its existing explanation.
   The paste textarea gains `className="auto-textarea"`. Pasted lines read
   back from the server after a reload (finding 3).
3. Search the voice library — unchanged form, plus the result-count line
   under the button: "the library returned 12 voices; they are listed below."
4. **Delivery direction — moved here, directly above the voice rows.**
   Heading promoted to `h2`; sub-line stays "how the lines should be read —
   required to cast"; textarea gains `className="auto-textarea"`.
5. Voice rows, grouped: quiet `h3` "auditioned voices" (saved shortlist plus
   any row with a job or take), then quiet `h3` "search results". When a cast
   is underway, one quiet line above the groups: "casting is underway;
   auditions wait until it finishes."

Row-level additions inside the `ready` state:

- Above the cast button: quiet line "casting locks this voice in and deletes
  the other auditioned voices."
- After the cast button, when the direction is empty: quiet span "write the
  delivery direction above first."
- POST-refusal errors render inside the row that was clicked, not at the
  page top.

Why slot 4 and not the status quo: the direction is the cast's input, and
after this reflow the cast buttons live in the group immediately beneath it —
"above" in the button's hint is one short scroll at most, usually none. Why
not a direction box inside each ready row: the direction is one value per
character, and duplicating a shared editable field across rows makes typing
in one box change another, which is worse confusion than the one it removes.
A sticky cast bar was considered and rejected as pattern machinery a
one-person console does not need.

Constraint check: no auto-render or auto-retry is introduced anywhere above;
the delivery direction remains required before a cast files (the server check
at `casting.ts:370` is untouched); every proposed string is a plain-grammar
description of a visible thing; no modals, tours, or tooltip libraries.
