# Go back to a gate — rulings taken during execution, and what is deferred

**Plan:** `docs/plans/2026-12-09-go-back-to-a-gate.md`. **Spec:** `docs/specs/2026-12-09-go-back-to-a-gate-design.md`. **Branch:** `go-back`, executed 2026-12-09. This file is the durable record of the decisions the controller took while the plan ran, and of the items the reviews raised that this branch does not do. The SDD ledger they were first written in (`.superpowers/sdd/2026-12-09-go-back-to-a-gate/progress.md`) is git-ignored scratch and will be deleted.

## 1 · Rulings (R-01 … R-07)

- **R-01 (Task 1 review).** The "target not approved" refusal of `planGoBack` is unreachable through `run()`: a target whose last gate event is a rejection or a `gate_returned` is itself open or running, so no gate downstream of it can be open at the same time. It is covered by unit-testing the pure `planGoBack` on a constructed `Event[]`, never by hand-writing a log file.
- **R-02 (Task 2 review).** `gateView` uses the engine's `downstreamOf` on the built `Pipeline`, not the plan's local walk over the description. One rule, one home. The fix wave went further (R-07): `returnable` is now "the gates for which `planGoBack` answers ok".
- **R-03 (Task 2 review).** `POST …/go-back` requires `expectedAttempt` (spec §4.1 over the plan's optional field). The gate **answer** route's contract is unchanged by this plan; a fix-round commit that tightened it was reverted (b097c74).
- **R-04 (Task 3 quiz).** The editor link's confirm text reads "You have typed notes. Leave them behind and open the editor?" so it is true for reject and for go back.
- **R-05 (whole-branch review, Important).** The gate attempt cap counts **rejections** (`gate_answered` with `approved: false`), not opens. A return costs nothing towards the cap and `rejected N times` states the true count. Attempt numbers are unchanged, so the stale-tab guard is unchanged. Before this ruling a return from `final-gate` (cap 2) spent its only rejection.
- **R-06 (whole-branch review, Important).** The loss of a casting-gate pick on a return that crosses `casting-gate` is **disclosed, not fixed**, in this plan: the preview says the manifest is rebuilt from the cast index. The durable fix is Plan L2's (§2.1 below).
- **R-07 (whole-branch review, Critical).** Batch readiness is **transitive**: a reset step is ready only when every step in its upstream closure is completed or bypassed. The batcher used to check direct dependencies only, which let a step downstream of a crossed gate run ahead of the redo it depended on. The flaw predates this branch (`withdrawApproval` had the same exposure); this branch fixes it for both.

## 2 · Deferred, with the reason

### 2.1 For Plan L2 (the casting stop, re-planned)

- **Write the casting-gate pick into the cast index at approval.** Today `applyCastingPicks` writes a pick into `tts-script.json` only. Any step that rebuilds the manifest from `Canon/cast.json` (`tts-script`, after a return or a withdraw across `casting-gate`) recasts the guest from the index. The s02e02 filing of 2026-12-07 did this by hand after the episode. The fix belongs with the casting stop's redesign (needs from the script's speakers; voices for every speaker).

### 2.2 Engine

- **`goBack`'s appends are not atomic.** A crash after the `step_reset` events and before `gate_returned` leaves the open gate open with its upstream work reset; approving it then would let the reset steps rerun behind an approval of the old artifact. A retry completes cleanly because already-reset steps drop out of the filter. `withdrawApproval` has the same exposure. Fix both together if the event log ever gains batch appends.
- **`withdrawApproval`'s scan ignores `gate_returned`.** Harmless today: a finished run has re-answered every target. Fold it into `lastGateEvent` if withdraw is ever allowed on an unfinished run.
- **The run-id refusal is asserted with a loose regex** (`/run id mismatch/`) where the spec gives exact wording. Copies the existing `answerGate` and `withdrawApproval` tests; tighten all three together.

### 2.3 Console

- **The moved banner says "Your answer was refused"** after a refused go-back. The spec calls go-back "a third answer", so the sentence is accurate; left as is.
- **`projectSteps` clears `error` on the closed gate's row but not on the target's row.** An approved target carries no error; left as is.
- **A go-back from the Run page or the Board.** The verb lives on the Gate page, where the open gate and the notes box are (spec §7).

### 2.4 Rulings for Ryan, not taken here (spec §7)

- **An audio preview before the script gate.** The case of 2026-12-08 would not have arisen if the showrunner could hear the draft before approving it. New step, new ruling.
- **Re-asking a crossed gate whose artifact changed.** Ruled out on 2026-12-09 (option 1 over 3). Revisit only if R-06's disclosure proves insufficient in practice.
- **A cap or a "good enough after N rounds" rule for the script panel.** The loop is uncapped by the ruling of 2026-10-15; s02e03's panel took 13 rounds and $71.27. Not part of this plan.
