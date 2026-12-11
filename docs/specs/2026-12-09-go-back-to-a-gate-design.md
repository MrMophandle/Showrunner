# Go back to a gate — a third answer on an open gate — design

**Date:** 2026-12-09. **Status:** design approved in chat by Ryan on 2026-12-09 ("yes, write the spec, and start dev"), after three rulings taken one at a time the same evening (§1). **Extends:** the gate model of `engine/src/runner.ts` as it stands at Showrunner `main` f34992d (PR #125): `answerGate`, `resetSteps`, `withdrawApproval` and `runGateStep`. **Changes nothing** in any show repository.

## 0 · What this is

An open gate gets a third verb beside approve and reject: **go back**. The showrunner names an earlier gate of the same run that was approved, writes notes, and chooses whether the earlier gate's fix agent and re-run set should act on the notes before that gate reopens. The engine closes the open gate without answering it, returns every non-gate step downstream of the earlier gate to pending, leaves the approvals of the gates in between standing, and reopens the earlier gate. The console offers the verb on the Gate page, shows before the click exactly which steps will run again and which approvals are kept, and after the reopen says which files were edited behind the review panel's back.

The case that produced this spec: on 2026-12-08 Ryan listened to s02e03 at the audio gate and heard phrasing the script needed to change. The engine offered no route from an open audio gate back to the script gate. "Re-run from here" and "withdraw approval" are both refused while a gate is open, and a run is always either working or parked at a gate, so from the audio gate the only moves were approve (start the paid image stage) and reject (the audio fixer rewrites the speech manifest and never the script). The honest route that night was a hand edit of `script.md` plus an audio rejection whose notes restated the edit, with a hand commit afterwards. This spec makes that a button.

## 1 · Rulings this spec implements

- **2026-12-09 (Ryan), the choice between notes and the reopened gate:** "3, with 2 as the default." The go-back form offers both "revise with the writer and the review panel first" and "reopen the gate as is," and **"reopen the gate as is" is the default.** The reasoning accepted in chat: the case that produced the spec is sentence-level phrasing where the showrunner knows the words; the case that wants the writer's help is real but rarer.
- **2026-12-09 (Ryan), the gates crossed on the way back:** "1." **A crossed gate keeps its approval and is walked past**, exactly as `withdrawApproval` already leaves later gates. The safety net named in chat stands: the `refs-ready` guard still stops the run before the manifest is built if an edit adds a speaker with no LOCKED voice. **Superseded 2026-12-10 (Ryan, issue #127): crossed gates are re-asked on the way forward, with the previous answer as the default — spec 2026-12-11 (`2026-12-11-go-back-replays-forward-design.md`) §2.** Logs written under this ruling replay as it states.
- **2026-12-09 (Ryan), the design as presented in five sections:** approved as written, with the one amendment §3.4 records (the attempt number).
- **Standing (Plan D's record, `withdrawApproval`'s doc comment):** a gate is never reset; an approval is invalidated only by an explicit decision the showrunner takes about that gate. This spec adds a second such decision beside withdraw. It does not add a reset of a gate.
- **Standing (Ryan, 2026-10-27):** a gate's markdown artifact is editable from the gate it is being read at. The reopened gate's editor link is therefore already there; §5.3 only adds the notice beside it.

## 2 · Vocabulary

- **The open gate**, written `from` in code and in this spec: the gate the run is parked at when the showrunner goes back. On 2026-12-08 that was `audio-gate`.
- **The target gate**, written `to`: the earlier gate the showrunner returns to. It must be a gate of the same pipeline, upstream of `from`, whose last answer in this run is an approval. On 2026-12-08 that would have been `script-gate`.
- **A crossed gate:** an approved gate downstream of `to` and upstream of `from`. On 2026-12-08, `casting-gate`.
- **Revise:** the showrunner's choice that the target gate's `onReject` fix agent and `rerunOnReject` set should run on the notes before the target reopens. Off by default (§1).

## 3 · The engine

### 3.1 One new event kind

`gate_returned` joins `EventKind` in `engine/src/steps.ts`. It is written **with `stepId` = `from`** (the open gate it closes), once per go-back, with this payload:

```json
{ "to": "script-gate", "notes": "…", "by": "console:ryanperkowski", "revise": false, "attempt": 1 }
```

`attempt` is the attempt `from` was open at, recorded so the log says which message the showrunner was looking at when they left it. `notes` is required and non-empty: the reopened gate shows it (§3.5), and a return with no reason is the one kind of return the record cannot explain.

### 3.2 `goBack`, beside `withdrawApproval` in `engine/src/runner.ts`

```ts
export async function goBack(
  pipeline: Pipeline, log: EventLog, runId: string, from: StepId, to: StepId,
  answer: { notes: string; by: string; revise: boolean; expectedAttempt?: number },
): Promise<{ reset: StepId[]; crossedGates: StepId[] }>
```

Refusals, each a thrown `Error` whose message the console passes through as a 409, in this order:

1. an empty log: `no run in the log at <path>` (the wording `answerGate` uses);
2. a run id mismatch: `run id mismatch: the log at <path> is run "<x>", not "<y>"` (same wording as `answerGate`);
3. no open gate, or an open gate other than `from`: `gate "<from>" is not open on run <runId>`;
4. an `expectedAttempt` that is not the open attempt: `gate "<from>" is open at attempt <n>, not <m>` (same wording as `answerGate`; the console always sends it, for the same stale-tab reason);
5. `to` is not a gate of the pipeline: `"<to>" is not a gate of this pipeline`;
6. `to` is not upstream of `from`, which includes `to === from`: `gate "<to>" is not upstream of gate "<from>"`. Upstream means `from ∈ downstreamOf(pipeline, [to])`;
7. `to` is not approved in this run, meaning its last `gate_opened`/`gate_answered`/`gate_returned`-targeting event is not a `gate_answered` with `approved: true`: `gate "<to>" is not approved on run <runId>` (the `withdrawApproval` wording);
8. empty notes after trimming: `notes are required to go back: the reopened gate shows them`.

What it writes, in this order, after the refusals pass:

1. `step_reset` for every id in `downstreamOf(pipeline, [to])` that is not `to`, is not a gate, and has a status in the derived state — the `withdrawApproval` filter verbatim — with payload `{ by: "goback:<from>" }`. The crossed gates are never reset, and neither is `from`, which is a gate.
2. `gate_returned` with `stepId: from` and the payload of §3.1.
3. **Only when `revise` is true:** `gate_answered` with `stepId: to` and payload `{ approved: false, notes, by, withdrawn: true, returnedFrom: from, attempt: <to's last approved attempt> }`. This is the `withdrawApproval` answer with one more field, so the next `run()` takes the ordinary rejection path for `to`: fix agent, `rerunOnReject` closure, reopen at the next attempt. The reopened gate's rejections list shows the notes, as it does for any rejection.

A finished run is not a valid starting point (there is no open gate on a finished run; refusal 3 covers it), so `goBack` never writes `run_resumed`.

The returned `reset` is the list from step 1 in pipeline order; `crossedGates` is every gate strictly between the two — in `downstreamOf(pipeline, [to])`, not in `downstreamOf(pipeline, [from])`, and not `to` — whose derived status is `completed`, in pipeline order. A gate downstream of `from` also keeps its approval, but it is not crossed on the way back and is not listed. The same two lists are what §3.3 computes without writing.

### 3.3 `planGoBack`, the preview

```ts
export function planGoBack(pipeline: Pipeline, events: Event[], from: StepId, to: StepId):
  { ok: true; reset: StepId[]; crossedGates: StepId[]; agents: StepId[] } | { ok: false; error: string }
```

Pure: it runs refusals 3, 5, 6 and 7 of §3.2 against `deriveRunState(events)` and returns `{ ok: false, error }` with the same wording instead of throwing, or the two lists `goBack` would produce, plus `agents: StepId[]`, the reset steps that are agent steps, which rerun regardless of edits. `goBack` calls it so the two cannot disagree. The console's preview route (§4.2) calls it so the page can say what a click will do before the click.

### 3.4 What `deriveRunState` does with `gate_returned`

In `engine/src/state.ts`, a new case:

- `delete s.openGate` — the run no longer waits on `from`.
- `delete s.steps[from]; delete s.results[from]` — `from` returns to pending, so the pass reaches it again once the work upstream of it is redone, and it opens again on its own ordinary message.
- `s.gateAttempts[from]` is **left as it is.** The reopen of `from` therefore carries the next attempt number. **This amends the chat design of 2026-12-09, which said a return "does not spend one of its attempts."** The attempt number is the protection `answerGate` has against a tab left open across a change: a tab still showing audio-gate attempt 1 (the mix the showrunner heard before going back) must not be able to approve audio-gate attempt 1 again once that is a different mix. The cap is unaffected: after this spec's fix wave the cap counts rejections (`gate_answered` with `approved: false`), not opens, so a return costs nothing towards it and `rejected N times` states the true count.
- When `revise` is false: `delete s.steps[to]; delete s.results[to]` — the target's approval leaves the projection, so the pass reaches `to` as a pending step. When `revise` is true the `gate_answered` that follows does this work the way every rejection does, and this case touches `to` not at all.
- `s.results[\`${to}:returned\`] = { from, notes, by }` — the record the reopened gate's message is built from (§3.5). Cleared by the next `gate_answered` on `to`: for an as-is return that is the showrunner's eventual answer at the reopened gate; for a revise return it is the withdrawn rejection `goBack` writes at once, so the reopened gate carries the notes in its rejections list and not under this key. Either way, a second return later in the same run shows only its own notes.

### 3.5 What `runGateStep` does on the way back

Today `runGateStep` finds the step's last gate event among `gate_opened` and `gate_answered` and acts on it: an open gate stays waiting, an approval completes the gate on its recorded answer, a rejection runs the fix path. Two more events join that scan:

- a `gate_returned` **whose `stepId` is this step** (this gate is the `from` of a return), and
- a `gate_returned` **whose payload `to` is this step and whose `revise` is false** (this gate is the target of an as-is return).

When the last such event is a `gate_returned`, the gate is treated as never opened and never answered: it falls through to the open path, with `attempt = (gateAttempts[id] ?? 0) + 1`. For a target with `revise: true` the scan finds the later `gate_answered` and the rejection path runs unchanged.

The opened message of a target reached this way is the gate's ordinary rendered message with one paragraph in front of it:

```
Returned here from audio-gate by console:ryanperkowski: <notes>
```

The paragraph is built from `ctx.results["<to>:returned"]` and is absent when that key is absent, so a gate reached the ordinary way renders exactly as today. The target's `maxAttempts` and the rest of its behaviour are untouched: an as-is reopen is attempt `n+1` for a gate last open at `n`.

`from` reopens, later, on its own ordinary message with no prefix: by then the work between `to` and `from` has been redone and the message describes the new result.

### 3.6 What the pass does afterwards

Nothing new beyond the readiness rule at the end of this section. Once `goBack` has written its events the next `run()` replays the log: the reset steps are pending and run again in order (a script step whose inputs and outputs are unchanged is served from cache, as today); crossed gates keep their `completed` status and the pass skips them without re-executing the gate step; `to` opens (§3.5) or runs its fix path (§3.2 step 3); and after `to` is approved the pass continues through the crossed gates to `from`, which opens again as a fresh attempt.

Agent steps are never served from cache, so an as-is return reruns every reset agent step whatever was edited: on the s02e03 example, `publish-copy` and `tts-script`. The rebuilt manifest decides whether `tts-generate` hits its per-segment cache. `tts-script` rebuilds the manifest from the cast index, so a guest take picked at the casting gate that differs from the index's voice is recast from the index; the preview says so whenever `casting-gate` is crossed (§5.1), and the durable fix — writing the pick into the index at approval — is Plan L2's.

A reset step is ready to run only when every step in its transitive upstream closure is completed or bypassed; before this spec the batcher checked direct dependencies only, which let a step downstream of a crossed gate run ahead of the redo it depends on.

For s02e03 as it stood on 2026-12-08, an as-is return from `audio-gate` to `script-gate` resets, in pipeline order: `publish-copy`, `write-commit`, `refs-ready`, `tts-script`, `validate-manifest`, `tts-generate`, `truncation-qc`, `pace-qc`, `breath-qc`, `audio-mix`. `casting-gate` is the one crossed gate. After the showrunner edits `script.md` in place and approves the reopened script gate, `publish-copy` runs, `write-commit` makes a second write-phase commit carrying the edit, the manifest is rebuilt, the casting gate is walked past, the changed segments are synthesised, QC and the mix run, and the audio gate opens as attempt 2.

### 3.7 Invariants that stay true

- **A gate is never reset.** `goBack` writes no `step_reset` for any gate. The target is reopened by `gate_returned`, the showrunner's explicit decision, and the crossed gates keep their approvals.
- **The log is the only state.** A worker restarted after the events are written derives the same picture from the log alone; `gate_returned` is replayed like every event.
- **A return never pays twice.** A worker that crashes between `goBack` and the reopen writes nothing on resume that `goBack` already wrote: the events are appended by the console's request, not by the pass.
- **No show's name in the engine or the console.** Fixtures use Harbor Lights.

## 4 · The console server

### 4.1 `POST /api/shows/:show/episodes/:id/runs/:run/go-back`

Body `{ from: string, to: string, notes: string, revise: boolean, expectedAttempt: number }`. Shape refusals are 400 with the wording family of the gate route (`from must be a non-empty string`, `to must be a non-empty string`, `notes must be a string`, `revise must be true or false`, `expectedAttempt must be an integer`). A held lock is a 409 (`run <run> is held by pid <n>`), as for every other move. An engine refusal is a 409 carrying the engine's message. On success the route spawns a worker, as `withdraw` does, and answers `{ runId, pid, reset, crossedGates, agents }`, the engine's two lists and its agent subset (§3.3) beside the worker's pid. A read-only show refuses it in the middleware like every other POST.

### 4.2 `GET /api/shows/:show/episodes/:id/runs/:run/go-back?to=<gate>`

Answers `planGoBack` for the run's open gate as `from`: `{ ok: true, reset, crossedGates, agents }` or `{ ok: false, error }`, both as 200, because a refusal here is an answer the page shows beside the select and not a failure of the request. Reads only; allowed on a read-only show.

### 4.3 `GateView` gains two fields

In `console/shared/types.ts`:

```ts
/** The earlier gates of this run the showrunner may go back to from this one: every gate upstream
 *  of the open gate whose last answer is an approval, in pipeline order, with the engine's standing
 *  purpose so the select can say what each gate is for. Empty at the first gate of a run. */
returnable: { stepId: string; purpose: string }[];
/** The gate's markdown artifacts that have changed on disk since the step that last wrote them, as
 *  `handEdits` (engine/src/provenance.ts) answers it from this run's log: the file, and the step
 *  whose recorded output hash it no longer matches. The page prints one line per entry beside the
 *  artifact, so an edit made after the review panel's last verdict is on the page and not only in
 *  the log. Empty when nothing was edited. */
handEdits: { path: string; recordedBy: string }[];
```

`gateView` in `console/server/gates.ts` fills both. `returnable` is the set of gates for which `planGoBack` answers `ok` with the open gate as `from`, so the page and the engine cannot disagree about what may be returned to. `handEdits` is `handEdits(ctx, paths)` from the engine's provenance module over the gate's `markdown` artifacts, with a `RunContext` of `{ runId, episodeId, showRoot, results: {}, events }`.

## 5 · The Gate page

### 5.1 The go-back control

Below the approve and reject buttons in the "your answer" section, when `view.returnable` is non-empty and the show is writable, a third group headed **go back**:

- a select, "to", listing `returnable` as `<stepId> — <purpose>`, with a leading "choose a gate…" row;
- the existing notes box is shared: going back needs notes, and the button says so when the box is empty, in the wording the reject button already uses for its own case ("going back needs notes — the reopened gate shows them");
- a checkbox, unchecked by default: **"revise with the writer and the review panel first"**, with the one-line explanation under it: "Unchecked, the gate reopens as it is and you edit in place. Checked, your notes go to that gate's fix agent and its re-run set before it reopens.";
- the preview: as soon as a gate is chosen the page calls §4.2 and prints, under the select, "these run again: <reset list>" and, when there are any, "these gates keep their approvals and are not re-asked: <crossedGates>". Under that line, when `agents` is non-empty, "these agent steps run again whether or not you edited anything, because agent steps are never served from cache: <agents>"; and when `crossedGates` includes `casting-gate`, "the speech manifest is rebuilt from the cast index, so a guest take picked at the casting gate that differs from the index's voice is recast from the index". When the answer is `{ ok: false }` the error is printed there instead and the button stays disabled;
- the button, **"go back to <stepId>"**, disabled until a gate is chosen, the preview has answered `ok`, and the notes box has words. It posts §4.1 with `expectedAttempt: view.attempt`, then navigates to the run page the way approve and reject do.

The reject button's existing guard against leaving typed notes behind when opening the editor covers the shared notes box without change.

### 5.2 What the page says on a refusal

An engine refusal is printed in the same place the refused-answer notice already appears, with the engine's message verbatim. The attempt-mismatch refusal gets the same "what this page is showing you is attempt N" sentence the answer path shows, because it is the same mistake.

### 5.3 The hand-edit notice on a reopened gate

Beside each markdown artifact's label, when `view.handEdits` names its path: **"edited after `<recordedBy>` wrote it — the review panel did not see this version."** The sentence is drawn for any gate, not only a returned one, because the condition is the same wherever it arises: the file on disk is not the file the log says a step produced. On the reopened script gate after an as-is return and an in-place edit, this is the line that keeps the record honest about what the panel reviewed.

### 5.4 The returned-from paragraph

The gate's message already prints on the page; the paragraph §3.5 prefixes arrives inside it and needs no new rendering. The Run page's step rail shows the reset markers with `reset by goback:<from>`, through the marker it already draws for every `step_reset`.

## 6 · Tests

Engine, in `engine/test/gate.test.ts`, a `describe("goBack")` beside `withdrawApproval`'s, on a five-step fixture pipeline of the same shape (`make → g → after → g2 → last`, extended with a third gate `g3` after `last` so there is a crossed gate and an open gate):

1. **As-is return.** Run to `g3` open, approving `g` and `g2`. `goBack(…, "g3", "g", { revise: false, notes })` returns `reset: ["after", "last"]` and `crossedGates: ["g2"]`; the log carries `step_reset` for `after` and `last` with `by: "goback:g3"`, one `gate_returned` with `stepId: "g3"`, and **no** `gate_answered` for `g`; the next `run()` opens `g` at attempt 2 with a message that begins `Returned here from g3 by t: <notes>`, and the fix agent did not run. Approving `g` then runs `after` and `last`, walks past `g2` without opening it, and opens `g3` at attempt 2 with its ordinary message.
2. **Revise return.** Same setup with `revise: true`: the log carries a `gate_answered` for `g` with `{ approved: false, withdrawn: true, returnedFrom: "g3", notes }`; the next `run()` runs the fix agent with the notes, re-runs `make`, and opens `g` at attempt 2 with the ordinary message and the notes in its rejections.
3. **Refusals.** Each of §3.2's refusals 3, 5, 6, 7 and 8 by message, plus the wrong run id and the attempt mismatch. In particular `goBack(…, "g3", "g3", …)` is refused as not upstream, and a return to a gate that was rejected and never approved is refused as not approved.
4. **`planGoBack` agrees with `goBack`.** The preview's lists equal the lists the real call returns on the same log, and the preview writes nothing.
5. **State derivation.** `deriveRunState` on a log ending in `gate_returned` reports no open gate, `from` and `to` absent from `steps`, `gateAttempts[from]` unchanged, and `results["<to>:returned"]` set; a following `gate_answered` on `to` clears that key.

Console, in `console/test/app.test.ts` and `console/test/gates.test.ts`: the POST route's shape refusals, the 409 on a held lock, the 409 carrying an engine refusal, and the success shape; the GET preview's two answers; `gateView.returnable` listing exactly the approved upstream gates in order and empty at a run's first gate; `gateView.handEdits` naming a markdown artifact edited after the step that wrote it and empty otherwise. A client projection test for the button's enabled condition if the page keeps that logic in a pure function, which it should.

## 7 · Out of scope, recorded for later rulings

- **An audio preview before the script gate.** The case of 2026-12-08 would not have arisen if the showrunner could hear the draft before approving it. That is a new step and a new ruling.
- **Re-asking a crossed gate whose artifact changed.** Ruled out on 2026-12-09 (§1, option 1 chosen over 3). If a return ever adds a speaker, `refs-ready` catches the uncast voice; a changed manifest with the same speakers is not re-asked.
- **Going back across phase commits as git history.** A second write-phase commit after a return is a second commit; the engine does not amend or revert the first. The show's history shows both, which is the truthful record.
- **A go-back from the Run page or the Board.** The verb lives on the Gate page, where the open gate and the notes box are. The Run page keeps withdraw for finished runs.

## 8 · Change log

- 2026-12-09: written from the chat design of 2026-12-09, with one amendment: the returned-from gate's attempt number increments (§3.4), where the chat design said it would not.
- 2026-12-09: the fix wave after the whole-branch review. The gate attempt cap counts rejections, not opens (§3.4); a batch candidate is ready only when its transitive upstream closure is done (§3.6); `planGoBack` returns `agents` (§3.3, §4.2); the preview names the agent steps that rerun and warns when `casting-gate` is crossed (§5.1); and the prose of §3.4, §3.6 and §4.3 is corrected to match the code.
