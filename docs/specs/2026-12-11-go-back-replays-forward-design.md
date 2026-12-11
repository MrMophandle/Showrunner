# Go back replays forward — every gate re-asked, generated work swept — design

**Date:** 2026-12-11. **Status:** implements Ryan's rulings of 2026-12-10/11 (issue #127), given
verbatim in §1. **Amends:** the go-back design of 2026-12-09
(`docs/specs/2026-12-09-go-back-to-a-gate-design.md`), whose §1 crossed-gate ruling this spec
**supersedes** on Ryan's explicit word. **Changes nothing** in any show repository.

## 0 · What this is

The 2026-12-09 go-back walks past the gates between the target and the open gate ("a crossed gate
keeps its approval") and resets the steps between them without touching their files, trusting the
step cache and each script's own skip logic to redo what changed. On 2026-12-10 that combination
shipped stale audio to the audio gate: the showrunner went back from `audio-gate` to
`script-gate`, edited the opening line, and came forward — `casting-gate` was never re-asked,
`tts-generate` ran for 3.8 seconds because every segment file already existed, and the attempt-2
mix carried roughly 151 of 204 segments rendered from the superseded script (the QC steps caught
53, including the edited opening, which is the only reason the mix's first line was right).

This spec makes the return honest, per the rulings below: a return re-asks **every** gate on the
way forward, with the showrunner's previous answer carried as the default so an unchanged decision
costs one click; and the **generated** files downstream of the target are deleted at the moment of
the return, so the redo starts from nothing and no skip logic can serve yesterday's bytes.
Hand-made files are never deleted.

## 1 · Rulings this spec implements

Ryan, 2026-12-10, verbatim (issue #127):

> My expectation is that, if I start from the audio gate (or further) and return to the script
> gate, that every gate moving forward (and I know this differs from my previous ruling) is
> revisited. In the case of the casting gate, my previous selection is selected by default
> allowing me to just click accept, but that all my script changes flow into the next gates. I
> should not have to instruct the audio gate to 'really read the script again'...it should happen
> automatically. Me going backwards in steps to correct something has the penalty of losing all
> audio TTS work (not just individual clips or chunks).

Ryan, 2026-12-11, on scope (issue #127):

> Handmade shots, IE images that I supplied rather than generated programmatically should be
> untouched and remain as options.

The "previous ruling" Ryan names is the 2026-12-09 spec's §1 choice ("a crossed gate keeps its
approval and is walked past"). **That ruling is superseded for the crossed gates: they are re-asked.**
Everything else of the 2026-12-09 spec stands — the verb, the preview, the notes, the revise
choice, the attempt numbering, the hand-edit notice.

## 2 · The four behaviours

1. **Every gate forward of the target is re-asked.** After a return from `from` to `to`, the pass
   reopens `to`, then every crossed gate in pipeline order as the redone work reaches it, then
   `from`. No gate between `to` and the run's former position completes on a recorded approval.
2. **A re-asked gate carries the previous answer as its default.** The reopened gate's message
   says it is a re-ask, names the return that caused it, and states the previous answer. At the
   casting gate the previous picks arrive pre-selected, so an unchanged casting is one click of
   approve. A re-ask is never a bypass: the gate opens, and the showrunner answers it.
3. **Generated derived files are deleted at the return.** Every reset step that declares `derived`
   files (§3.3) has them deleted before the return's events are written. For a return past the
   audio stage that is all of `Production/<ep>/audio/` — every segment, the manifest, the mix —
   which is the ruling's stated penalty, accepted. Seeded synthesis is deterministic, so a segment
   whose text and seed are unchanged reproduces bit-identically; the penalty is wall-clock, never
   a re-randomised take.
4. **Hand-made files survive.** A file the showrunner supplied is a decision, not derived work: it
   is never listed by any step's `derived` and is never deleted. Concretely: a shot whose
   shot-list entry has `source: "showrunner"` keeps its PNG; guest voice references and locked
   voices are not derived; the script and outline are agent-written markdown that the next pass
   rewrites whole, and are not deleted (git history keeps every committed version).

## 3 · The engine

### 3.1 `gate_returned` carries the crossed gates

The payload of §3.1 of the 2026-12-09 spec gains one field, written by `goBack` from the plan it
already computes:

```json
{ "to": "script-gate", "notes": "…", "by": "console:ryanperkowski", "revise": false,
  "attempt": 1, "crossedGates": ["casting-gate"] }
```

The event carries the complete decision so `deriveRunState` stays pipeline-free: the state pass
never has to ask which gates lie between two others. **A `gate_returned` without the key (a log
written before this spec) replays exactly as before** — crossed gates keep their approvals on old
logs, because rewriting what a recorded event meant is falsifying the record.

### 3.2 What changes in the state and the gate step

- **`deriveRunState` (`engine/src/state.ts`), the `gate_returned` case:** for each id in
  `payload.crossedGates`, `delete s.steps[id]; delete s.results[id]`, and set
  `s.results["<id>:reasked"] = { from, to, notes, by }`. The crossed gates leave the projection
  the same way the target does, so the forward pass reaches each as a pending step. The
  `<id>:reasked` record is cleared by the next `gate_answered` on that gate, exactly as
  `<to>:returned` is.
- **`lastGateEventAt` (`engine/src/runner.ts`):** the scan also counts a `gate_returned` whose
  `payload.crossedGates` includes the gate. It is the one home of the gate-standing rule (spec
  2026-12-09 §3.5), so `runGateStep`, `planGoBack` and the console's `returnable` list all see a
  crossed gate as reopened without a second copy of the rule.
- **`runGateStep`:** a gate whose last standing event is a `gate_returned` that crossed it falls
  through to the open path at `attempt = (gateAttempts[id] ?? 0) + 1`, like the target. Its
  message is the ordinary rendered message with one paragraph in front, built from
  `<id>:reasked` and the gate's last approved answer (found by the same scan):

  ```
  Asked again on the way forward, after the return from audio-gate to script-gate by
  console:ryanperkowski: <notes>
  You approved this gate before the return (attempt 2). Approve it again to continue, or answer
  differently if the redone work changed your mind.
  ```

- **Attempt numbering and the cap:** a re-asked gate opens at the next attempt number (the
  stale-tab protection of spec 2026-12-09 §3.4), and costs nothing toward `maxAttempts`, whose
  cap counts rejections.

### 3.3 `derived`: the files a step generates, declared for the sweep

`StepBase` (`engine/src/steps.ts`) gains:

```ts
/** The files this step's execution writes beyond its declared `outputs` — or recomputes freely —
 *  that a go-back must delete when the step is reset, as show-relative paths; a directory deletes
 *  recursively. Declared only where a script's own skip logic or an undeclared output could
 *  otherwise serve bytes from before the return (the stale-audio incident of 2026-12-10). A path
 *  the showrunner's own hand made must never be listed: compute the list and leave hand-made
 *  entries out. Absent = the return deletes nothing for this step. */
derived?: (showRoot: string) => Promise<string[]>;
```

`goBack` gains the show root (`goBack(pipeline, log, runId, from, to, answer, showRoot)`), and —
after every refusal passes and **before any event is appended** — computes the `derived` lists of
every step in the plan's `reset`, de-duplicates, and deletes each path (`rm -rf` semantics; a
missing path is not an error). Deletion-then-append is the crash-safe order: a crash between the
two leaves the gate still open and the files gone, and a second click deletes nothing and writes
the events — whereas append-then-delete could record a return whose stale files survived, which is
the incident again.

`planGoBack` returns one more list, `sweeps: StepId[]` — the reset steps that declare `derived` —
so the preview can say what a click will delete before the click, without touching the filesystem.

### 3.4 What declares `derived` in the episode pipeline

| Step | `derived` returns | Spared |
|---|---|---|
| `tts-generate` | `Production/<ep>/audio/segments` (directory) and `Production/<ep>/audio/manifest.json` | nothing — no hand-made audio exists |
| `audio-mix` | the mix WAV | nothing |
| `nano-banana-generate`, `image-regenerate-1`, `image-regenerate-2` | each listed shot's PNG under `Production/<ep>/images/`, read from the shot list, **excluding entries whose `source` is `"showrunner"`** | hand-made shots, per the 2026-12-11 ruling |
| `image-sheet`, `image-sheet-final` | the contact sheet | nothing |

The renderer steps share one list function. A shot list that cannot be read answers the empty
list: no shot list means no generated PNGs to name, and a return must not fail on a stage that
never ran. Agent-written markdown (`tts-script.json`, the shot list, the script, the outline)
declares nothing: an agent step is never served from cache, rewrites its file whole on the way
forward, and its committed history is the record — deleting it would buy no honesty and would
cost the on-disk copy between the return and the rewrite.

`tts-generate.py`'s skip-if-exists stays as it is; once this spec's sweep (§3.3) lands, the skip
is scoped to what it was for — resuming a crashed or QC-patched render **within one attempt**,
where the manifest has not changed under it. The sweep is what makes that scope true across a
return.

### 3.5 The casting answer rides the log

`answerGate` (`engine/src/runner.ts`) accepts `picks?: Record<string, string>` in its answer and
records it verbatim in the `gate_answered` payload. The log is the only state; the manifest copy
of a pick dies whenever `tts-script` rebuilds the manifest, which is exactly what a return does —
so the durable copy of the showrunner's casting is his recorded answer. (This is the small half of
Plan L2's "write the pick durably at approval"; the index write remains Plan L2's.)

## 4 · The console

### 4.1 The server

- **The gate answer route** (`POST …/runs/:run/gate`) passes the casting `picks` it already
  receives into `answerGate`, so they land in the `gate_answered` payload. The manifest write
  (`applyCastingPicks`) stays exactly as it is — the manifest is still what the takes are cast
  into; the log copy is what survives a rebuild.
- **The go-back route** passes `ctx.showRoot` to `goBack` and returns the plan's `sweeps` beside
  `reset`, `crossedGates` and `agents`. The preview route returns `sweeps` the same way.
- **`CastingGuest`** (`console/shared/types.ts`) gains `prior?: string`: the take this guest was
  cast to in this run's last approved casting answer, verbatim and even when that take no longer
  exists — the page owns the directory listing, so the page decides between pre-selecting the
  take and naming it as gone (§4.2), and it can only name a path it was given.
  `castingOf`/`gateView` fill it from the run's events.

### 4.2 The Gate page

- **The casting picker pre-selects `prior`** wherever it is present — on a re-asked casting gate
  after a return, and equally on an ordinary rejection round. The previous selection arrives
  selected; approve is one click. A guest whose prior take no longer exists arrives unselected,
  with the line "your earlier pick, `<path>`, is no longer among the takes."
- **The go-back preview's wording changes with the semantics.** "these gates keep their approvals
  and are not re-asked" becomes **"these gates are asked again on the way forward, each with your
  earlier answer shown: <crossedGates>"**. The casting-recast warning of spec 2026-12-09 §5.1 is
  replaced by "your casting picks are carried to the re-asked casting gate as the default". A new
  line when `sweeps` is non-empty: **"the generated files of <sweeps> are deleted and remade —
  for the audio stage that is every TTS segment and the mix"**. Files the showrunner supplied are
  named as kept when the image renderer is in the sweep: "shots you made yourself are kept."
- The re-asked gate's prefix paragraph (§3.2) arrives inside the gate's message and needs no new
  rendering, exactly as the 2026-12-09 spec's returned-from paragraph does.

## 5 · What this deliberately does not change

- **A rejection still resets only its `rerunOnReject` closure and deletes nothing.** The image
  gate's economy depends on it: its fix agent deletes exactly the PNGs to re-pay, and the renderer
  re-renders only those. The audio reject path keeps its QC net. The known gap — an audio
  rejection whose fix agent edits a segment's text leaves skip-if-exists to serve the old bytes
  unless QC catches the mismatch — is recorded in §7 for its own ruling, not silently fixed here.
- **Old logs replay as written.** A `gate_returned` without `crossedGates` means what it meant on
  2026-12-09.
- **`withdrawApproval` is untouched.** It acts on a finished or parked run with no open gate; its
  semantics were not part of the ruling.
- **Phase commits stay append-only history** (spec 2026-12-09 §7).

## 6 · Tests

Engine (`engine/test/gate.test.ts`, extending the `goBack` describe on the fixture pipeline
`make → g → after → g2 → last → g3`):

1. **Crossed gate re-asked.** As-is return from `g3` to `g` with `g2` approved: the
   `gate_returned` payload carries `crossedGates: ["g2"]`; the forward pass opens `g2` (not
   completes it) at attempt 2 with a message beginning "Asked again on the way forward"; approving
   `g2` reaches `g3` as a fresh attempt.
2. **Previous answer in the re-ask.** The re-asked `g2`'s message names the prior approval's
   attempt; `deriveRunState` carries `results["g2:reasked"]` until `g2` is answered, then clears it.
3. **The sweep deletes derived and spares the rest.** A fixture step declaring
   `derived` (one file, one directory, one spared path it leaves unlisted): after `goBack` the
   listed paths are gone, the spared file remains, and the events were appended after the
   deletion (a `derived` that throws aborts the return before any event).
4. **Old logs.** A hand-built log whose `gate_returned` has no `crossedGates` still completes the
   crossed gate on its recorded approval.
5. **Picks ride the answer.** `answerGate` with `picks` records them in the payload;
   `deriveRunState` is unaffected.
6. **`planGoBack` agrees** and returns `sweeps` without touching the filesystem.

Console (`console/test/app.test.ts`, `gates.test.ts`): the gate route records picks through to the
log; `castingOf` fills `prior` from the last approved answer and omits it when the take is gone;
the go-back POST and GET carry `sweeps`; the preview wording. Pipeline test
(`engine/test/pipeline.test.ts` or its home): the episode pipeline's `derived` declarations name
the audio paths and exclude a `source: "showrunner"` shot.

## 7 · Out of scope, recorded for later rulings

- **Content-keyed segment rendering.** A per-segment input hash (text, seed, delivery, fx) beside
  the WAVs would make `tts-generate` honest under every path — rejection, crash, return — and
  would let a future ruling relax the wholesale sweep without re-importing the incident. Not
  built: the 2026-12-10 ruling chose the sweep, and the reject path's QC net is the standing
  behaviour.
- **The stale-listen fix is #128's** (cache headers and per-attempt media URLs), separate from
  this spec.
- **Plan L2's index write at casting approval** stands as planned; §3.5 only makes the run's own
  record durable.

## 8 · Change log

- 2026-12-11: written from Ryan's rulings of 2026-12-10/11 (issue #127), superseding the
  2026-12-09 spec's §1 crossed-gate choice on his word.
