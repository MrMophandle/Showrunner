import type { Event } from "./events.js";

export type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped" | "waiting" | "bypassed";

/** The step_skipped reason that marks a step bypassed by its own `when` rather than skipped by a
 *  broken dependency. Written by the runner, read here; the two must not drift apart. */
export const BYPASS_REASON = "when: false";

export interface GateState { stepId: string; attempt: number; message: string; openedAt: string }

export interface Progress { done: number; total: number; unit: string; message?: string }

export interface Position { stepId: string; startedAt: string; progress?: Progress }

export interface RunState {
  runId: string;
  finished: boolean;
  status?: "completed" | "failed";
  steps: Record<string, StepStatus>;
  results: Record<string, unknown>;
  openGate?: GateState;
  position?: Position;
  lastEventAt?: string;
  gateAttempts: Record<string, number>;
}

export function deriveRunState(events: Event[]): RunState {
  const s: RunState = { runId: events[0]?.runId ?? "", finished: false, steps: {}, results: {}, gateAttempts: {} };
  for (const e of events) {
    s.lastEventAt = e.ts;
    const id = e.stepId;
    switch (e.kind) {
      case "run_started":
        break;
      case "run_finished":
        s.finished = true;
        s.status = e.payload["status"] === "completed" ? "completed" : "failed";
        delete s.position;
        // A finished run has nothing open. A gate left open by a run that then failed would
        // otherwise be reported as still awaiting an answer that can never be acted on.
        delete s.openGate;
        break;
      case "run_resumed":
        // A failed run reopened by resumeRun(): the failure and everything it swept become
        // pending again, and the run is no longer finished. Completed and bypassed steps keep
        // their status — nothing about them changed.
        s.finished = false;
        delete s.status;
        for (const [stepId, st] of Object.entries(s.steps)) {
          if (st === "failed" || st === "skipped") delete s.steps[stepId];
        }
        break;
      case "step_reset":
        // Written by a gate rejection (payload.by is the gate), by a red panel round (payload.by is
        // "panel:<panel id>:round-<n>") or by resetSteps (payload.by is "operator"): the step's work
        // is invalidated, so it returns to pending and its result leaves ctx.results until it
        // completes again. A panel resets itself as part of its own batch, which is what returns it
        // to pending so the restarted pass evaluates the re-run reviewers.
        if (id) {
          delete s.steps[id];
          delete s.results[id];
          if (s.position?.stepId === id) delete s.position;
        }
        break;
      case "panel_round":
        // A `panel` step's record that a round came back red: the round number, the verdicts, the
        // round's cost and the weekly figure. **It changes no status, no result and no position**,
        // and the case is written out rather than left to `default` so that is a rule rather than
        // an accident of this switch. The panel's own status comes from its step_started,
        // step_completed, step_failed and step_reset like any step's; the round's effect on the
        // other steps arrives as the step_reset batch written immediately after this event, which
        // the case above applies. A reader that wants the round — the agent executor's
        // `{{prior.*}}` and `{{round.*}}`, the console's run view — reads the event out of the log
        // itself, because the round is history rather than state: every round the run has paid for
        // is still in the log after the last one is projected away.
        break;
      case "step_started":
        if (id) { s.steps[id] = "running"; s.position = { stepId: id, startedAt: e.ts }; }
        break;
      case "step_waiting":
        // The agent executor sleeping out a plan usage limit before it resumes the same query. The
        // step is **still in flight**: it must read as neither completed nor failed, or the runner
        // would skip a step that is about to finish and the console would draw a run as done while
        // a worker is still sleeping on it. `default: break` below would already leave the step
        // "running" from its step_started, and the case is written out anyway — it makes the
        // in-flight rule a rule rather than an accident of the switch, and a log whose step_started
        // was lost to a crash between the two writes still reports the step running.
        //
        // **The position is not touched at all, and that is a ruling** (the whole-branch review of
        // 2026-10-15, ruling I-21). `position` means "the last step to have *started*" in the two
        // places that document it (`console/server/runs.ts`'s projection comment and
        // `console/src/components/StepRail.tsx`'s note), and a wait is not a start. Under the
        // console's production default of `--concurrency 7` a plan limit is account-wide, so all
        // seven in-flight agent steps hit it and each emits its own step_waiting: moving the
        // position would churn seven times and land on whichever executor emitted last, naming one
        // wait at random and leaving six unnamed at the altitude. The step rail prints the reason
        // on every waiting row, so all seven are named on the same page either way.
        //
        // The cost, paid knowingly: a log that lost its step_started to a crash between the two
        // writes has no position at all, so the Run view's step altitude reads "nothing in flight"
        // for it. That log still reports the step `running` here, so the console still answers
        // "crashed" for the run, and both the rail and the Board still draw the row.
        if (id) s.steps[id] = "running";
        break;
      case "step_progress":
        if (id && s.position?.stepId === id) {
          const p = e.payload;
          const progress: Progress = { done: Number(p["done"]), total: Number(p["total"]), unit: String(p["unit"] ?? "") };
          if (typeof p["message"] === "string") progress.message = p["message"];
          s.position = { ...s.position, progress };
        }
        break;
      case "step_completed":
      case "step_cached":
        if (id) {
          s.steps[id] = "completed";
          if ("result" in e.payload) s.results[id] = e.payload["result"];
          if (s.position?.stepId === id) delete s.position;
        }
        break;
      case "step_failed":
        if (id) {
          s.steps[id] = "failed";
          if (s.position?.stepId === id) delete s.position;
          // A gate that fails its attempt cap is failed, not waiting.
          if (s.openGate?.stepId === id) delete s.openGate;
        }
        break;
      case "step_skipped":
        // Two different outcomes share one event kind: a step its own `when` turned off is
        // "bypassed" and its dependents still run; a step a broken dependency took out is
        // "skipped" and its dependents do not.
        if (id) {
          s.steps[id] = e.payload["reason"] === BYPASS_REASON ? "bypassed" : "skipped";
          if (s.position?.stepId === id) delete s.position;
        }
        break;
      case "gate_opened":
        if (id) {
          // A malformed attempt must not poison the attempt number with NaN: `runGateStep` opens
          // the next attempt as this number plus one, and `answerGate` compares a tab's
          // `expectedAttempt` against it, so NaN would make every answer a stale one.
          const raw = Number(e.payload["attempt"] ?? 1);
          const attempt = Number.isFinite(raw) ? raw : 1;
          s.steps[id] = "waiting";
          s.gateAttempts[id] = attempt;
          s.openGate = { stepId: id, attempt, message: String(e.payload["message"] ?? ""), openedAt: e.ts };
          if (s.position?.stepId === id) delete s.position;
        }
        break;
      case "gate_answered":
        if (id) {
          // An answer of any kind settles a return that reopened this gate (§3.4), and equally a
          // re-ask of a gate a return crossed (spec 2026-12-11 §3.2).
          delete s.results[`${id}:returned`];
          delete s.results[`${id}:reasked`];
          if (s.openGate?.stepId === id) delete s.openGate;
          if (e.payload["approved"] === true) {
            s.steps[id] = "completed";
            s.results[id] = e.payload;
          } else {
            // Every rejection note the gate has received in this run, in order, under a key a
            // later step may render: the canon reviewer's provenance rule (spec §2.3) needs them
            // after the gate's own fix agent has come and gone.
            const key = `${id}:rejections`;
            const prior = Array.isArray(s.results[key]) ? (s.results[key] as unknown[]) : [];
            s.results[key] = [...prior, String(e.payload["notes"] ?? "")];
            // A rejected gate leaves the step "running" with no open gate. The runner
            // re-executes any step whose status is not terminal and does not consult
            // `position` to decide that, so the gate is re-executed: it runs the fix agent
            // and reopens at the next attempt.
            s.steps[id] = "running";
          }
        }
        break;
      case "gate_returned":
        // The showrunner's "go back" (spec 2026-12-09 §3.4): this gate is the one they left. It
        // closes unanswered and returns to pending, so the pass reaches it again once the work
        // upstream of it is redone and opens it on its ordinary message. Its attempt count is left
        // alone on purpose: the reopen carries the next number, which is what keeps a tab left
        // open on the old attempt from approving the new one (`answerGate`'s expectedAttempt).
        //
        // The target is reopened in one of two ways. Without `revise` its approval leaves the
        // projection here, so the pass reaches it as a pending step and `runGateStep` opens it
        // (the `gate_returned` it finds in the scan is what stops it completing on the old
        // approval). With `revise` the `gate_answered` written right after this event does that
        // work the way every rejection does, and this case leaves the target's status alone.
        // Either way the return is recorded under `<to>:returned` for the reopened gate's message,
        // and the next `gate_answered` on the target clears it.
        if (id) {
          if (s.openGate?.stepId === id) delete s.openGate;
          delete s.steps[id];
          delete s.results[id];
          if (s.position?.stepId === id) delete s.position;
          const to = typeof e.payload["to"] === "string" ? e.payload["to"] : undefined;
          if (to !== undefined) {
            if (e.payload["revise"] !== true) { delete s.steps[to]; delete s.results[to]; }
            s.results[`${to}:returned`] = { from: id, notes: String(e.payload["notes"] ?? ""), by: String(e.payload["by"] ?? "") };
          }
          // The gates the return crossed are re-asked on the way forward, each with the
          // showrunner's previous answer as the default (spec 2026-12-11 §3.2). The event carries
          // the list so this pass stays pipeline-free; a log written before the key exists
          // replays as it was recorded, crossed approvals standing.
          const crossed = Array.isArray(e.payload["crossedGates"]) ? e.payload["crossedGates"] : [];
          for (const g of crossed) {
            if (typeof g !== "string") continue;
            delete s.steps[g];
            delete s.results[g];
            s.results[`${g}:reasked`] = { from: id, to, notes: String(e.payload["notes"] ?? ""), by: String(e.payload["by"] ?? "") };
          }
        }
        break;
      default:
        break;
    }
  }
  return s;
}
