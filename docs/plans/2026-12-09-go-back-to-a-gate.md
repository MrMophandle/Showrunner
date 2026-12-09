# Go Back To A Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An open gate gains a third answer, "go back": the showrunner names an earlier approved gate of the same run, the engine closes the open gate unanswered, resets the non-gate steps downstream of the earlier gate, keeps the crossed gates' approvals, and reopens the earlier gate either as it is (default) or after its fix agent and re-run set act on the notes.

**Architecture:** One new event kind (`gate_returned`) carries the decision in the log; `deriveRunState` projects it, `runGateStep` honours it when it reaches either gate, and two new runner functions (`planGoBack`, pure, and `goBack`, which writes) sit beside `withdrawApproval`. The console server adds a preview GET and an acting POST beside `withdraw`, and two fields on `GateView` (`returnable`, `handEdits`). The Gate page adds the control under approve and reject, with the preview printed before the click and a hand-edit notice beside an edited artifact.

**Tech Stack:** Engine `@showrunner/engine` (TS strict, NodeNext, vitest 4); console (Hono 4 + React 18, vitest + jsdom). No Python, no templates, no show-side change.

**Spec:** `docs/specs/2026-12-09-go-back-to-a-gate-design.md` (approved 2026-12-09, committed 0a55658 on branch `go-back`). The spec's section numbers are cited throughout as §N.

**Branch:** `go-back`, from `main` f34992d (PR #125). The PR targets `main`; Ryan merges.

## Global Constraints

- **A gate is never reset** (§3.7). `goBack` writes no `step_reset` whose `stepId` is a gate; the open gate is closed by `gate_returned`, the target is reopened by `gate_returned` (as-is) or `gate_answered` (revise), and the crossed gates keep their approvals.
- **The log is the only state** (§3.7). Nothing in this plan keeps a go-back anywhere but the run's event log; a worker restarted after the events are written derives the same picture.
- **Refusal wording is the engine's, passed through** (§3.2, §4.1). The console repeats the engine's messages verbatim as 409s; the three wordings shared with `answerGate` and `withdrawApproval` are reused character for character.
- **`gateAttempts[from]` is untouched by a return** (§3.4). The reopened `from` gate carries the next attempt number, which is what keeps `expectedAttempt` meaningful across a return.
- **The pipeline has 65 steps and seven gates.** No step is added or removed; every test that pins the count stays at 65.
- **The show-name grep stays clean:** `grep -rniwE 'dead ?light|deadlight|sarn|sable|opha|cricket|remo|trent|ilvaren|coalvane|the mute|ansa|mardo' engine/ scripts/ render/ tools/ console/ --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=show-data --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.pytest_cache --exclude-dir=public` prints nothing. Fixtures use Harbor Lights: Vale, the Warden, Pim, Maeve, Harbor.
- **Suites green at every commit:** `npm run typecheck -w engine && npm test -w engine`; `npm run build -w engine && npm run typecheck -w console && npm test -w console` (the console reads the built engine).
- Commit messages end with the two trailers, each on its own line: `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9`. Prose follows `~/.claude/CLAUDE.md` (name the actor, complete sentences, anchored references). Guard every commit with `&&` so a failing test never commits.
- Never dispatch subagents from an implementer; the controller reviews.

---

### Task 1: The engine — `gate_returned`, its projection, the gate executor, `planGoBack` and `goBack`

**Files:**
- Modify: `engine/src/steps.ts:7-13` (the `EventKind` union)
- Modify: `engine/src/state.ts` (new `case "gate_returned"`, and one line in `case "gate_answered"`)
- Modify: `engine/src/runner.ts` (new exports `planGoBack`, `goBack` after `withdrawApproval` at line 152; `runGateStep` at lines 472-590)
- Test: `engine/test/gate.test.ts` (new `describe("goBack")`), `engine/test/state.test.ts` (new cases)

**Interfaces:**
- Consumes: `downstreamOf(pipeline, ids)` (`engine/src/pipeline.ts:21`), `deriveRunState` (`engine/src/state.ts`), `EventLog` (`engine/src/events.ts`).
- Produces, for Task 2:
  ```ts
  export type GoBackPlan = { ok: true; reset: StepId[]; crossedGates: StepId[] } | { ok: false; error: string };
  export function planGoBack(pipeline: Pipeline, events: Event[], from: StepId, to: StepId): GoBackPlan;
  export async function goBack(
    pipeline: Pipeline, log: EventLog, runId: string, from: StepId, to: StepId,
    answer: { notes: string; by: string; revise: boolean; expectedAttempt?: number },
  ): Promise<{ reset: StepId[]; crossedGates: StepId[] }>;
  ```
  and the event kind `"gate_returned"` with payload `{ to, notes, by, revise, attempt }` written with `stepId: from` (§3.1); `RunState.results["<to>:returned"]` set to `{ from, notes, by }` after an as-is return and cleared by the next `gate_answered` on `to` (§3.4).

- [ ] **Step 1: Add the event kind**

In `engine/src/steps.ts`, change the line

```ts
  | "gate_opened" | "gate_answered"
```

to

```ts
  | "gate_opened" | "gate_answered" | "gate_returned"
```

Run `npm run typecheck -w engine`. Expected: clean (the union only grew).

- [ ] **Step 2: Write the failing state tests**

Append to `engine/test/state.test.ts`, inside a new `describe`, using the file's existing `ev` helper if it has one (read the file first; if its helper is named differently, use that name — the shape below assumes `ev(kind, stepId?, payload?)` building `{ ts, runId: "r1", stepId, kind, payload }`; if no helper exists, write one locally in the new describe):

```ts
describe("gate_returned", () => {
  it("closes the open gate, returns it and an as-is target to pending, leaves the attempt count, and records the return for the target", () => {
    const s = deriveRunState([
      ev("run_started"),
      ev("step_completed", "make", { result: "ok" }),
      ev("gate_opened", "g", { attempt: 1, message: "ok?" }),
      ev("gate_answered", "g", { approved: true, attempt: 1 }),
      ev("step_completed", "after", { result: "ok" }),
      ev("gate_opened", "g2", { attempt: 1, message: "ok2?" }),
      ev("gate_answered", "g2", { approved: true, attempt: 1 }),
      ev("step_completed", "last", { result: "ok" }),
      ev("gate_opened", "g3", { attempt: 2, message: "ok3?" }),
      ev("step_reset", "after", { by: "goback:g3" }),
      ev("step_reset", "last", { by: "goback:g3" }),
      ev("gate_returned", "g3", { to: "g", notes: "scene two reads wrong aloud", by: "t", revise: false, attempt: 2 }),
    ]);
    expect(s.openGate).toBeUndefined();
    expect(s.steps["g3"]).toBeUndefined();
    expect(s.steps["g"]).toBeUndefined();
    expect(s.results["g"]).toBeUndefined();
    expect(s.steps["g2"]).toBe("completed");
    expect(s.steps["after"]).toBeUndefined();
    expect(s.gateAttempts["g3"]).toBe(2);
    expect(s.results["g:returned"]).toEqual({ from: "g3", notes: "scene two reads wrong aloud", by: "t" });
    expect(s.finished).toBe(false);
  });

  it("with revise, leaves the target's approval to the gate_answered that follows, and that answer clears the return record", () => {
    const base = [
      ev("run_started"),
      ev("gate_opened", "g", { attempt: 1, message: "ok?" }),
      ev("gate_answered", "g", { approved: true, attempt: 1 }),
      ev("gate_opened", "g3", { attempt: 1, message: "ok3?" }),
      ev("gate_returned", "g3", { to: "g", notes: "n", by: "t", revise: true, attempt: 1 }),
    ];
    const mid = deriveRunState(base);
    expect(mid.steps["g"]).toBe("completed");
    expect(mid.results["g:returned"]).toEqual({ from: "g3", notes: "n", by: "t" });
    const after = deriveRunState([...base, ev("gate_answered", "g", { approved: false, notes: "n", withdrawn: true, returnedFrom: "g3", attempt: 1 })]);
    expect(after.steps["g"]).toBe("running");
    expect(after.results["g:returned"]).toBeUndefined();
    expect(after.results["g:rejections"]).toEqual(["n"]);
  });
});
```

Run `npm test -w engine -- state`. Expected: both FAIL (no `gate_returned` case; `g3` still open, `results["g:returned"]` undefined).

- [ ] **Step 3: Project `gate_returned` in `deriveRunState`**

In `engine/src/state.ts`, after the `case "gate_answered": { … }` block's closing `break;`, add:

```ts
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
        }
        break;
```

And inside `case "gate_answered":`, as the first line under `if (id) {`, add:

```ts
          // An answer of any kind settles a return that reopened this gate (§3.4).
          delete s.results[`${id}:returned`];
```

Run `npm test -w engine -- state`. Expected: PASS.

- [ ] **Step 4: Write the failing runner tests**

Append to `engine/test/gate.test.ts`, after the `describe("withdrawApproval")` block. Add `goBack, planGoBack` to the import from `../src/runner.js`.

```ts
describe("goBack", () => {
  /** make → g → after → g2 → last → g3. `g` has a fix agent and re-runs `make` on rejection, so a
   *  revise return exercises the whole rejection path; `g2` is the crossed gate; `g3` is where the
   *  showrunner stands when they go back. */
  async function goBackSetup() {
    const root = await mkdtemp(path.join(tmpdir(), "show-"));
    const calls: string[] = [];
    const executors: Executors = {
      script: async (step) => { calls.push(step.id); return { ok: true }; },
      agent: async (step, ctx) => { calls.push(`${step.id}:${String(ctx.results["g:rejection"] ?? "")}`); return { ok: true, text: "fixed", toolCalls: 1 }; },
    };
    const pipeline: Pipeline = { name: "p", steps: [
      { kind: "script", id: "make", argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["make"], message: () => "ok?", rerunOnReject: ["make"], onReject: { kind: "agent", id: "fix", promptFile: "f.md", model: "m", allowedTools: [], context: "fresh" } },
      { kind: "script", id: "after", dependsOn: ["g"], argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g2", dependsOn: ["after"], message: () => "ok2?" },
      { kind: "script", id: "last", dependsOn: ["g2"], argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g3", dependsOn: ["last"], message: () => "ok3?", maxAttempts: 5 },
    ] };
    const log = new EventLog(EventLog.logPath(root, "s02e01", "r1"));
    const ctx = { runId: "r1", episodeId: "s02e01", showRoot: root };
    // Run to g3 open, approving g and g2 on the way.
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: true, by: "t" });
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g2", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 1 } });
    expect(calls).toEqual(["make", "after", "last"]);
    return { pipeline, log, ctx, executors, calls };
  }

  it("as is: resets the work downstream of the target, keeps the crossed gate, reopens the target at once with the notes, and later reopens the gate it left as the next attempt", async () => {
    const { pipeline, log, ctx, executors, calls } = await goBackSetup();
    const result = await goBack(pipeline, log, "r1", "g3", "g", { notes: "scene two reads wrong aloud", by: "t", revise: false, expectedAttempt: 1 });
    expect(result).toEqual({ reset: ["after", "last"], crossedGates: ["g2"] });
    const events = await log.read();
    expect(events.filter((e) => e.kind === "step_reset").map((e) => [e.stepId, e.payload["by"]])).toEqual([["after", "goback:g3"], ["last", "goback:g3"]]);
    const returned = events.filter((e) => e.kind === "gate_returned");
    expect(returned).toHaveLength(1);
    expect(returned[0]).toMatchObject({ stepId: "g3", payload: { to: "g", notes: "scene two reads wrong aloud", by: "t", revise: false, attempt: 1 } });
    expect(events.filter((e) => e.kind === "gate_answered" && e.stepId === "g")).toHaveLength(1);
    expect(events.some((e) => e.kind === "step_reset" && (e.stepId === "g" || e.stepId === "g2" || e.stepId === "g3"))).toBe(false);

    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    if (r.status !== "waiting") return;
    expect(r.gate.message).toBe("Returned here from g3 by t: scene two reads wrong aloud\n\nok?");
    expect(calls).toEqual(["make", "after", "last"]); // no fix agent, nothing re-run yet

    await answerGate(log, "r1", "g", { approved: true, by: "t", expectedAttempt: 2 });
    const r2 = await run({ pipeline, ctx, log, executors });
    expect(r2).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 2, message: "ok3?" } });
    expect(calls).toEqual(["make", "after", "last", "after", "last"]);
    // g2 was walked past on its approval: opened once in the whole log.
    expect((await log.read()).filter((e) => e.kind === "gate_opened" && e.stepId === "g2")).toHaveLength(1);
  });

  it("revise: answers the target as a withdrawn rejection carrying the origin, so the fix agent and the re-run set run before it reopens", async () => {
    const { pipeline, log, ctx, executors, calls } = await goBackSetup();
    await goBack(pipeline, log, "r1", "g3", "g", { notes: "rewrite scene two", by: "t", revise: true });
    const events = await log.read();
    const answer = events.filter((e) => e.kind === "gate_answered" && e.stepId === "g").at(-1);
    expect(answer?.payload).toMatchObject({ approved: false, notes: "rewrite scene two", by: "t", withdrawn: true, returnedFrom: "g3", attempt: 1 });
    // The return event precedes the answer in the log.
    const iReturned = events.findIndex((e) => e.kind === "gate_returned");
    const iAnswer = events.lastIndexOf(answer!);
    expect(iReturned).toBeGreaterThan(-1);
    expect(iReturned).toBeLessThan(iAnswer);

    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2, message: "ok?" } });
    expect(calls.slice(3)).toEqual(["fix:rewrite scene two", "make"]);
    const state = deriveRunState(await log.read());
    expect(state.results["g:rejections"]).toEqual(["rewrite scene two"]);
    expect(state.results["g:returned"]).toBeUndefined();
  });

  it("refuses: a closed or different gate, a stale attempt, a non-gate target, a target not upstream, a target never approved, empty notes, and a wrong run id", async () => {
    const { pipeline, log, ctx, executors } = await goBackSetup();
    const ok = { notes: "n", by: "t", revise: false };
    await expect(goBack(pipeline, log, "r2", "g3", "g", ok)).rejects.toThrow(/run id mismatch/);
    await expect(goBack(pipeline, log, "r1", "g2", "g", ok)).rejects.toThrow(/gate "g2" is not open on run r1/);
    await expect(goBack(pipeline, log, "r1", "g3", "g", { ...ok, expectedAttempt: 7 })).rejects.toThrow(/gate "g3" is open at attempt 1, not 7/);
    await expect(goBack(pipeline, log, "r1", "g3", "make", ok)).rejects.toThrow(/"make" is not a gate of this pipeline/);
    await expect(goBack(pipeline, log, "r1", "g3", "g3", ok)).rejects.toThrow(/gate "g3" is not upstream of gate "g3"/);
    await expect(goBack(pipeline, log, "r1", "g3", "g", { ...ok, notes: "   " })).rejects.toThrow(/notes are required to go back/);
    // Nothing was written by any refusal.
    expect((await log.read()).some((e) => e.kind === "gate_returned" || e.kind === "step_reset")).toBe(false);

    // A target that was rejected and never approved is refused as not approved: open a fresh run
    // where g is rejected and the showrunner stands at g again after the fix.
    const root2 = await mkdtemp(path.join(tmpdir(), "show-"));
    const log2 = new EventLog(EventLog.logPath(root2, "s02e01", "r1"));
    const ctx2 = { ...ctx, showRoot: root2 };
    await run({ pipeline, ctx: ctx2, log: log2, executors });
    await answerGate(log2, "r1", "g", { approved: false, notes: "no", by: "t" });
    expect(await run({ pipeline, ctx: ctx2, log: log2, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    // From g there is no earlier gate; name g itself as the target to reach the "not upstream"
    // refusal first, then a pipeline where an earlier gate exists but was never approved:
    await expect(goBack(pipeline, log2, "r1", "g", "g", ok)).rejects.toThrow(/not upstream/);
    const empty = new EventLog(EventLog.logPath(root2, "s02e01", "r9"));
    await expect(goBack(pipeline, empty, "r9", "g3", "g", ok)).rejects.toThrow(/no run in the log/);
  });

  it("refuses a target approved and then withdrawn, because its last answer is a rejection", async () => {
    const { pipeline, log, ctx, executors } = await goBackSetup();
    // Approve g3 so the run completes, withdraw g2 so g2's last answer is a rejection, and run to g2 open.
    await answerGate(log, "r1", "g3", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "completed" });
    await withdrawApproval(pipeline, log, "r1", "g2", { notes: "again", by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g2", attempt: 2 } });
    // From g2, g is approved and upstream: allowed. g3 is downstream: refused as not upstream.
    expect(planGoBack(pipeline, await log.read(), "g2", "g")).toMatchObject({ ok: true, reset: ["after"], crossedGates: [] });
    expect(planGoBack(pipeline, await log.read(), "g2", "g3")).toEqual({ ok: false, error: 'gate "g3" is not upstream of gate "g2"' });
  });

  it("planGoBack agrees with goBack and writes nothing", async () => {
    const { pipeline, log } = await goBackSetup();
    const before = (await log.read()).length;
    const plan = planGoBack(pipeline, await log.read(), "g3", "g");
    expect(plan).toEqual({ ok: true, reset: ["after", "last"], crossedGates: ["g2"] });
    expect((await log.read()).length).toBe(before);
    expect(planGoBack(pipeline, await log.read(), "g2", "g")).toEqual({ ok: false, error: 'gate "g2" is not open on run r1' });
    expect(planGoBack(pipeline, await log.read(), "g3", "nope")).toEqual({ ok: false, error: '"nope" is not a gate of this pipeline' });
    const real = await goBack(pipeline, log, "r1", "g3", "g", { notes: "n", by: "t", revise: false });
    expect(real).toEqual({ reset: (plan as { reset: string[] }).reset, crossedGates: (plan as { crossedGates: string[] }).crossedGates });
  });
});
```

Also add `import { deriveRunState } from "../src/state.js";` at the top of the file if it is not already imported.

Run `npm test -w engine -- gate`. Expected: FAIL (`goBack` is not exported).

- [ ] **Step 5: Implement `planGoBack` and `goBack`**

In `engine/src/runner.ts`, after `withdrawApproval` (after its closing `}` at line 152), add:

```ts
export type GoBackPlan = { ok: true; reset: StepId[]; crossedGates: StepId[] } | { ok: false; error: string };

/** What a "go back" from the open gate `from` to the earlier gate `to` would do, without doing it
 *  (spec 2026-12-09 §3.3): the non-gate steps downstream of `to` that have a status, which `goBack`
 *  resets, and the approved gates strictly between the two, which keep their approvals and are
 *  walked past. The refusals it answers are the four that depend only on the log and the pipeline
 *  (§3.2 items 3, 5, 6, 7), in the same words `goBack` throws them with; the console's preview
 *  route shows the answer beside the select before the showrunner clicks. */
export function planGoBack(pipeline: Pipeline, events: Event[], from: StepId, to: StepId): GoBackPlan {
  const state = deriveRunState(events);
  if (!state.openGate || state.openGate.stepId !== from) {
    return { ok: false, error: `gate ${JSON.stringify(from)} is not open on run ${state.runId}` };
  }
  const byId = new Map(pipeline.steps.map((s) => [s.id, s] as const));
  if (byId.get(to)?.kind !== "gate") return { ok: false, error: `${JSON.stringify(to)} is not a gate of this pipeline` };
  const below = downstreamOf(pipeline, [to]);
  if (to === from || !below.includes(from)) {
    return { ok: false, error: `gate ${JSON.stringify(to)} is not upstream of gate ${JSON.stringify(from)}` };
  }
  let last: Event | undefined;
  for (const e of events) {
    if (e.stepId === to && (e.kind === "gate_opened" || e.kind === "gate_answered" || e.kind === "gate_returned")) last = e;
    if (e.kind === "gate_returned" && e.payload["to"] === to && e.payload["revise"] !== true) last = e;
  }
  if (!last || last.kind !== "gate_answered" || last.payload["approved"] !== true) {
    return { ok: false, error: `gate ${JSON.stringify(to)} is not approved on run ${state.runId}` };
  }
  const reset = below.filter((id) => id !== to && byId.get(id)?.kind !== "gate" && state.steps[id] !== undefined);
  // Crossed means strictly between the two gates: downstream of `to`, not downstream of `from`
  // (`downstreamOf` includes `from` itself in its own closure, which excludes it here too).
  const belowFrom = new Set(downstreamOf(pipeline, [from]));
  const crossedGates = below.filter((id) => id !== to && !belowFrom.has(id) && byId.get(id)?.kind === "gate" && state.steps[id] === "completed");
  return { ok: true, reset, crossedGates };
}

/** The showrunner's "go back" (spec 2026-12-09 §3.2): from the open gate `from`, return to the
 *  earlier approved gate `to`. The open gate closes unanswered; every non-gate step downstream of
 *  `to` is reset; the gates crossed on the way keep their approvals; and `to` reopens — at once on
 *  the current artifact when `revise` is false, or after its fix agent and re-run set act on the
 *  notes when `revise` is true, which is the `withdrawApproval` answer with `returnedFrom` added.
 *
 *  Refused, in this order and each before anything is written: an empty log, a wrong run id, a
 *  gate that is not the open one, a stale `expectedAttempt`, a target that is not a gate, a target
 *  not upstream of `from`, a target whose last answer is not an approval, and empty notes. The
 *  three wordings shared with `answerGate` and `withdrawApproval` are theirs verbatim. */
export async function goBack(
  pipeline: Pipeline, log: EventLog, runId: string, from: StepId, to: StepId,
  answer: { notes: string; by: string; revise: boolean; expectedAttempt?: number },
): Promise<{ reset: StepId[]; crossedGates: StepId[] }> {
  const events = await log.read();
  if (events.length === 0) throw new Error(`no run in the log at ${log.path}`);
  const state = deriveRunState(events);
  if (state.runId !== runId) {
    throw new Error(`run id mismatch: the log at ${log.path} is run ${JSON.stringify(state.runId)}, not ${JSON.stringify(runId)}`);
  }
  if (!state.openGate || state.openGate.stepId !== from) {
    throw new Error(`gate ${JSON.stringify(from)} is not open on run ${runId}`);
  }
  if (answer.expectedAttempt !== undefined && answer.expectedAttempt !== state.openGate.attempt) {
    throw new Error(`gate ${JSON.stringify(from)} is open at attempt ${state.openGate.attempt}, not ${answer.expectedAttempt}`);
  }
  const plan = planGoBack(pipeline, events, from, to);
  if (!plan.ok) throw new Error(plan.error);
  if (answer.notes.trim() === "") throw new Error("notes are required to go back: the reopened gate shows them");

  for (const id of plan.reset) await log.append({ runId, stepId: id, kind: "step_reset", payload: { by: `goback:${from}` } });
  await log.append({
    runId, stepId: from, kind: "gate_returned",
    payload: { to, notes: answer.notes, by: answer.by, revise: answer.revise, attempt: state.openGate.attempt },
  });
  if (answer.revise) {
    let lastAnswer: Event | undefined;
    for (const e of events) if (e.stepId === to && e.kind === "gate_answered") lastAnswer = e;
    const attempt = Number(lastAnswer?.payload["attempt"] ?? state.gateAttempts[to] ?? 1);
    await log.append({
      runId, stepId: to, kind: "gate_answered",
      payload: { approved: false, notes: answer.notes, by: answer.by, withdrawn: true, returnedFrom: from, attempt },
    });
  }
  return { reset: plan.reset, crossedGates: plan.crossedGates };
}
```

Run `npm run typecheck -w engine`. Expected: clean. Run `npm test -w engine -- gate`. Expected: the refusal tests and `planGoBack` test PASS; the as-is test FAILS at `run()` (the target completes on its old approval, or `g3` reads as still open) — that is Step 6's work.

- [ ] **Step 6: Teach `runGateStep` about returns**

In `engine/src/runner.ts` `runGateStep` (around line 480), replace the scan

```ts
  let lastGate: Event | undefined;
  let lastGateAt = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e && e.stepId === step.id && (e.kind === "gate_opened" || e.kind === "gate_answered")) { lastGate = e; lastGateAt = i; }
  }
  if (lastGate?.kind === "gate_opened") {
```

with

```ts
  let lastGate: Event | undefined;
  let lastGateAt = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e) continue;
    // This gate's own history, plus the two ways a "go back" (spec 2026-12-09 §3.5) reaches it: as
    // the gate the showrunner left (`stepId` is this step) or as the target of an as-is return
    // (`payload.to` is this step and `revise` is false). A revise return is followed by a
    // `gate_answered` on the target, which this scan finds on its own.
    const own = e.stepId === step.id && (e.kind === "gate_opened" || e.kind === "gate_answered" || e.kind === "gate_returned");
    const target = e.kind === "gate_returned" && e.payload["to"] === step.id && e.payload["revise"] !== true;
    if (own || target) { lastGate = e; lastGateAt = i; }
  }
  if (lastGate?.kind === "gate_opened") {
```

The existing `const lastAnswer = lastGate?.kind === "gate_answered" ? lastGate : undefined;` then leaves `lastAnswer` undefined for a `gate_returned`, so the function falls through to the open path with `attempt = attempts + 1`, which is what §3.5 asks.

Then, where the message is opened (just before `await emit("gate_opened", { attempt, message });`), add the returned-from paragraph:

```ts
  // A gate reopened by an as-is "go back" says so first (§3.5): the record deriveRunState keeps
  // under `<id>:returned` until the gate is answered. Absent on every other open, so an ordinary
  // gate renders exactly as before.
  const returned = ctx.results[`${step.id}:returned`];
  if (typeof returned === "object" && returned !== null) {
    const r = returned as Record<string, unknown>;
    message = `Returned here from ${String(r["from"] ?? "?")} by ${String(r["by"] ?? "?")}: ${String(r["notes"] ?? "")}\n\n${message}`;
  }
```

`message` is declared with `let` already; keep it so.

Run `npm test -w engine -- gate`. Expected: all six `goBack` tests PASS and every earlier gate test still PASSES.

- [ ] **Step 7: Full engine suite and the pinned counts**

Run `npm run typecheck -w engine && npm test -w engine`. Expected: green. If `engine/test/events.test.ts` or `steps-types.test.ts` enumerates `EventKind` members, add `"gate_returned"` where the test lists them (read the failure; do not weaken the assertion).

- [ ] **Step 8: Commit**

```bash
cd ~/GitHub/Showrunner && npm run typecheck -w engine && npm test -w engine && git add engine/src/steps.ts engine/src/state.ts engine/src/runner.ts engine/test/gate.test.ts engine/test/state.test.ts && git commit -F - <<'EOF'
engine: go back to a gate — gate_returned, planGoBack, goBack

A third answer on an open gate (spec 2026-12-09 §3). `goBack` closes the open
gate unanswered with one `gate_returned`, resets the non-gate steps downstream
of the earlier approved gate, leaves the crossed gates' approvals standing,
and reopens the target: at once on the current artifact, or as a withdrawn
rejection so its fix agent and re-run set act on the notes first.
`planGoBack` answers the same two lists without writing. `runGateStep` treats
a return as "never opened, never answered" for both gates it names and
prefixes the reopened target's message with the return. The left gate's
attempt count is untouched, so a stale tab cannot approve the new attempt.

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9
EOF
```

---

### Task 2: The console server — two routes, two `GateView` fields, the run projection and the event feed line

**Files:**
- Modify: `console/shared/types.ts` (`GateView`, after `casting?`)
- Modify: `console/server/gates.ts` (`gateView`: fill `returnable` and `handEdits`)
- Modify: `console/server/app.ts` (two routes after `withdraw`, which ends near line 1003; import `goBack`, `planGoBack`, `handEdits` from `@showrunner/engine`)
- Modify: `console/server/runs.ts:291-297` (`projectSteps`: a `case "gate_returned"`)
- Modify: `console/src/components/EventFeed.tsx:88-90` (a `case "gate_returned"` line)
- Test: `console/test/app.test.ts`, `console/test/gates.test.ts`

**Interfaces:**
- Consumes from Task 1: `goBack`, `planGoBack`, the `gate_returned` event, `results["<to>:returned"]`. Consumes `handEdits(ctx, files)` from `engine/src/provenance.ts` (exported through the engine index) with a `RunContext` of `{ runId, episodeId, showRoot, results: {}, events }`.
- Produces for Task 3:
  ```ts
  // GateView
  returnable: { stepId: string; purpose: string }[];
  handEdits: { path: string; recordedBy: string }[];
  // POST …/runs/:run/go-back  body { from, to, notes, revise, expectedAttempt } → 200 { runId, pid, reset, crossedGates } | 400 { error } | 409 { error }
  // GET  …/runs/:run/go-back?to=<gate>  → 200 { ok: true, reset, crossedGates } | 200 { ok: false, error }
  ```

- [ ] **Step 1: Write the failing gate-view tests**

Append to `console/test/gates.test.ts` inside `describe("the gate view")`:

```ts
  it("names the earlier approved gates the showrunner may go back to, in pipeline order, and none at a run's first gate", async () => {
    const approved = (stepId: string): SeedEvent[] => ([
      { stepId, kind: "gate_opened", payload: { attempt: 1, message: `approve ${stepId}` } },
      { stepId, kind: "gate_answered", payload: { approved: true, attempt: 1, by: "console:test" } },
    ]);
    const { ctx, store } = await parkedAt("audio-gate", [...approved("outline-gate"), ...approved("script-gate"), ...approved("casting-gate")]);
    const view = await gateView(ctx, store, "s02e01", "r1");
    expect(view!.returnable.map((g) => g.stepId)).toEqual(["outline-gate", "script-gate", "casting-gate"]);
    expect(view!.returnable[1]!.purpose).toMatch(/^The script is drafted/);
    store.close();

    const first = await parkedAt("outline-gate");
    expect((await gateView(first.ctx, first.store, "s02e01", "r1"))!.returnable).toEqual([]);
    first.store.close();

    // A gate rejected and never approved is not offered.
    const mixed = await parkedAt("casting-gate", [
      ...approved("outline-gate"),
      { stepId: "script-gate", kind: "gate_opened", payload: { attempt: 1, message: "approve" } },
      { stepId: "script-gate", kind: "gate_answered", payload: { approved: false, notes: "no", attempt: 1, by: "console:test" } },
    ]);
    expect((await gateView(mixed.ctx, mixed.store, "s02e01", "r1"))!.returnable.map((g) => g.stepId)).toEqual(["outline-gate"]);
    mixed.store.close();
  });

  it("names a markdown artifact edited after the step that wrote it, and nothing when the file is as recorded", async () => {
    const { createHash } = await import("node:crypto");
    const written = "# Script\n\nVale said nothing.\n";
    const hash = createHash("sha256").update(written).digest("hex");
    const { root, ctx, store } = await parkedAt("script-gate", [
      { stepId: "revise", kind: "step_completed", payload: { result: "ok", inputHashes: {}, outputHashes: { "Episodes/s02e01/script.md": hash } } },
    ]);
    await writeIn(root, "Episodes/s02e01/script.md", written);
    expect((await gateView(ctx, store, "s02e01", "r1"))!.handEdits).toEqual([]);
    await writeIn(root, "Episodes/s02e01/script.md", written + "\nThe Warden looked away.\n");
    expect((await gateView(ctx, store, "s02e01", "r1"))!.handEdits).toEqual([{ path: "Episodes/s02e01/script.md", recordedBy: "revise" }]);
    store.close();
  });
```

Run `npm run build -w engine && npm test -w console -- gates`. Expected: FAIL (`returnable`/`handEdits` undefined).

- [ ] **Step 2: Add the fields to `GateView`**

In `console/shared/types.ts`, after the `casting?: …` field of `GateView`, add (the comments are the spec's §4.3 text):

```ts
  /** The earlier gates of this run the showrunner may go back to from this one: every gate upstream
   *  of the open gate whose last answer is an approval, in pipeline order, with the engine's standing
   *  purpose so the select can say what each gate is for. Empty at the first gate of a run
   *  (spec 2026-12-09 §4.3). */
  returnable: { stepId: string; purpose: string }[];
  /** The gate's markdown artifacts that have changed on disk since the step that last wrote them, as
   *  `handEdits` (engine/src/provenance.ts) answers it from this run's log: the file, and the step
   *  whose recorded output hash it no longer matches. The page prints one line per entry beside the
   *  artifact, so an edit made after the review panel's last verdict is on the page and not only in
   *  the log. Empty when nothing was edited (spec 2026-12-09 §4.3, §5.3). */
  handEdits: { path: string; recordedBy: string }[];
```

- [ ] **Step 3: Fill them in `gateView`**

In `console/server/gates.ts`, add `handEdits` to the import from `@showrunner/engine` (the file already imports `deriveRunState`, `describePipeline`, `episodePipeline`; `RunContext` as a type if needed). Before the `return {` of `gateView`, add:

```ts
  // The gates the showrunner may go back to from here (spec 2026-12-09 §4.3): upstream of the open
  // gate — the open gate is downstream of them — and approved, meaning their last gate event in
  // this run is an approval. Pipeline order is the description's order.
  const downstream = (id: string): Set<string> => {
    const marked = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const step of description.steps) {
        if (marked.has(step.id)) continue;
        if (step.dependsOn.some((d) => marked.has(d))) { marked.add(step.id); grew = true; }
      }
    }
    return marked;
  };
  const lastGateEvent = new Map<string, (typeof events)[number]>();
  for (const e of events) {
    if (e.stepId !== undefined && (e.kind === "gate_opened" || e.kind === "gate_answered" || e.kind === "gate_returned")) lastGateEvent.set(e.stepId, e);
    if (e.kind === "gate_returned" && typeof e.payload["to"] === "string" && e.payload["revise"] !== true) lastGateEvent.set(e.payload["to"], e);
  }
  const returnable = description.steps
    .filter((s) => s.kind === "gate" && s.id !== gate.stepId && downstream(s.id).has(gate.stepId))
    .filter((s) => { const last = lastGateEvent.get(s.id); return last?.kind === "gate_answered" && last.payload["approved"] === true; })
    .map((s) => ({ stepId: s.id, purpose: s.purpose ?? "" }));

  // The markdown artifacts edited since the step that wrote them (§5.3), by the engine's own test.
  const artifacts = await gateArtifacts(ctx, episodeId, gate.stepId);
  const edited = await handEdits(
    { runId, episodeId, showRoot: ctx.showRoot, results: {}, events },
    artifacts.filter((a) => a.kind === "markdown").map((a) => a.path),
  );
  const handEdited = edited.map((h) => ({ path: h.file, recordedBy: h.recordedBy }));
```

and in the returned object replace `artifacts: await gateArtifacts(ctx, episodeId, gate.stepId),` with `artifacts,` and add `returnable,` and `handEdits: handEdited,` after `rejections,`.

Run `npm run typecheck -w console && npm test -w console -- gates`. Expected: PASS. (If `handEdits`' `RunContext` parameter rejects the literal because of a required field this plan did not list, read `engine/src/steps.ts:18-40` and supply it; do not cast.)

- [ ] **Step 4: Write the failing route tests**

Append to `console/test/app.test.ts`, after the `withdraw` tests (the `describe` they live in):

```ts
  it("GET …/go-back?to= previews what a return would do, and answers a refusal as data", async () => {
    const { root, app, store } = await appWith(await makeShow());
    const approved = (stepId: string) => ([
      { stepId, kind: "gate_opened", payload: { attempt: 1, message: `approve ${stepId}` } },
      { stepId, kind: "gate_answered", payload: { approved: true, attempt: 1, by: "console:test" } },
    ]);
    await seedRun(root, "s02e01", "r1", [
      { kind: "run_started", payload: { pipeline: "episode", episodeId: "s02e01" } },
      ...approved("outline-gate"),
      { stepId: "draft", kind: "step_completed", payload: { result: "ok" } },
      ...approved("script-gate"),
      { stepId: "publish-copy", kind: "step_completed", payload: { result: "ok" } },
      { stepId: "write-commit", kind: "step_completed", payload: { result: "COMMIT_OK abc" } },
      { stepId: "tts-script", kind: "step_completed", payload: { result: "ok" } },
      ...approved("casting-gate"),
      { stepId: "audio-mix", kind: "step_completed", payload: { result: "ok" } },
      { stepId: "audio-gate", kind: "gate_opened", payload: { attempt: 1, message: "listen" } },
    ]);
    const res = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back?to=script-gate");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reset: ["publish-copy", "write-commit", "tts-script", "audio-mix"], crossedGates: ["casting-gate"] });
    const bad = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back?to=image-gate");
    expect(bad.status).toBe(200);
    expect(await bad.json()).toEqual({ ok: false, error: 'gate "image-gate" is not upstream of gate "audio-gate"' });
    expect((await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back")).status).toBe(400);
    store.close();
  });

  it("POST …/go-back closes the open gate, resets downstream of the target, keeps the crossed gate, and spawns", async () => {
    const { root, app, store } = await appWith(await makeShow());
    const approved = (stepId: string) => ([
      { stepId, kind: "gate_opened", payload: { attempt: 1, message: `approve ${stepId}` } },
      { stepId, kind: "gate_answered", payload: { approved: true, attempt: 1, by: "console:test" } },
    ]);
    await seedRun(root, "s02e01", "r1", [
      { kind: "run_started", payload: { pipeline: "episode", episodeId: "s02e01" } },
      ...approved("script-gate"),
      { stepId: "tts-script", kind: "step_completed", payload: { result: "ok" } },
      ...approved("casting-gate"),
      { stepId: "audio-gate", kind: "gate_opened", payload: { attempt: 1, message: "listen" } },
    ]);
    const res = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back", json({ from: "audio-gate", to: "script-gate", notes: "scene two reads wrong aloud", revise: false, expectedAttempt: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json() as { runId: string; pid: number; reset: string[]; crossedGates: string[] };
    expect(body).toMatchObject({ runId: "r1", reset: ["tts-script"], crossedGates: ["casting-gate"] });
    expect(typeof body.pid).toBe("number");
    const events = await logEvents(root, "r1");
    const returned = events.find((e) => e.kind === "gate_returned");
    expect(returned).toMatchObject({ stepId: "audio-gate", payload: { to: "script-gate", notes: "scene two reads wrong aloud", by: "console:test", revise: false, attempt: 1 } });
    expect(events.filter((e) => e.kind === "step_reset").map((e) => [e.stepId, e.payload["by"]])).toEqual([["tts-script", "goback:audio-gate"]]);
    expect(events.filter((e) => e.kind === "gate_answered" && e.stepId === "script-gate")).toHaveLength(1);
    store.close();
  });

  it("POST …/go-back refuses bad shapes with 400, a held lock and an engine refusal with 409", async () => {
    const { root, app, store } = await appWith(await makeShow());
    await seedRun(root, "s02e01", "r1", [
      { kind: "run_started", payload: { pipeline: "episode", episodeId: "s02e01" } },
      { stepId: "outline-gate", kind: "gate_opened", payload: { attempt: 1, message: "approve" } },
    ]);
    const good = { from: "outline-gate", to: "outline-gate", notes: "n", revise: false, expectedAttempt: 1 };
    for (const [bad, message] of [
      [{ ...good, from: "" }, "from must be a non-empty string"],
      [{ ...good, to: 3 }, "to must be a non-empty string"],
      [{ ...good, notes: 1 }, "notes must be a string"],
      [{ ...good, revise: "yes" }, "revise must be true or false"],
      [{ ...good, expectedAttempt: 1.5 }, "expectedAttempt must be an integer"],
    ] as const) {
      const res = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back", json(bad));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: message });
    }
    const refused = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back", json(good));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'gate "outline-gate" is not upstream of gate "outline-gate"' });
    await writeLock(root, "s02e01", "r1", process.pid);
    const held = await app.request("/api/shows/show/episodes/s02e01/runs/r1/go-back", json(good));
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ error: expect.stringContaining("is held by pid") });
    store.close();
  });
```

`logEvents`, `json`, `writeLock` are the helpers the withdraw tests already use in this file (read how `logEvents` and `json` are defined near the top of the file and use the same names).

Run `npm test -w console -- app`. Expected: the three new tests FAIL (404 or missing route).

- [ ] **Step 5: Add the two routes**

In `console/server/app.ts`, add `goBack, planGoBack` to the `@showrunner/engine` import. After the `withdraw` route's closing `});`, add:

```ts
  /** The preview of a "go back" (spec 2026-12-09 §4.2): what the engine would reset and which
   *  approved gates it would walk past, for the run's open gate as `from` and `?to=` as the target.
   *  A refusal is a 200 carrying `{ ok: false, error }`, because it is an answer the Gate page prints
   *  beside the select and not a failure of the request. Reads only, so a read-only show may ask. */
  app.get("/api/shows/:show/episodes/:id/runs/:run/go-back", async (c) => {
    const ctx = c.get("ctx");
    const store = c.get("store");
    const checked = checkIds(c);
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    const { id, run } = checked;
    const to = c.req.query("to");
    if (to === undefined || to === "") return c.json({ error: "to must name a gate" }, 400);
    const { events } = await store.get(id, run);
    const open = deriveRunState(events).openGate;
    if (open === undefined) return c.json({ ok: false, error: `run ${run} has no open gate` });
    return c.json(planGoBack(pipelineFor(ctx, id), events, open.stepId, to));
  });

  /** The showrunner's "go back" (spec 2026-12-09 §4.1): from the open gate `from` to the earlier
   *  approved gate `to`, with notes and the choice of revising first. The engine writes the events
   *  and refuses the mistakes (409, its own wording); this route checks shapes, the lock, and spawns
   *  the worker that carries the run back, as `withdraw` does. */
  app.post("/api/shows/:show/episodes/:id/runs/:run/go-back", async (c) => {
    const ctx = c.get("ctx");
    const checked = checkIds(c);
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    const { id, run } = checked;
    const body = await readJsonBody(c);
    const from = body["from"];
    const to = body["to"];
    const notes = body["notes"] ?? "";
    const revise = body["revise"];
    const expectedAttempt = body["expectedAttempt"];
    if (typeof from !== "string" || from === "") return c.json({ error: "from must be a non-empty string" }, 400);
    if (typeof to !== "string" || to === "") return c.json({ error: "to must be a non-empty string" }, 400);
    if (typeof notes !== "string") return c.json({ error: "notes must be a string" }, 400);
    if (typeof revise !== "boolean") return c.json({ error: "revise must be true or false" }, 400);
    if (expectedAttempt !== undefined && !Number.isInteger(expectedAttempt)) return c.json({ error: "expectedAttempt must be an integer" }, 400);
    const held = await readLock(ctx, id, run);
    if (held?.alive === true) return c.json({ error: `run ${run} is held by pid ${held.pid}` }, 409);
    let result: { reset: string[]; crossedGates: string[] };
    try {
      result = await goBack(pipelineFor(ctx, id), logOf(ctx, id, run), run, from, to, {
        notes, by: ctx.operator, revise, ...(expectedAttempt !== undefined ? { expectedAttempt: expectedAttempt as number } : {}),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 409);
    }
    const { pid } = await spawnWorker(ctx, id, run);
    return c.json({ runId: run, pid, ...result });
  });
```

`deriveRunState` is already imported in `app.ts` (the reset route uses it); `pipelineFor`, `logOf`, `readLock`, `spawnWorker`, `checkIds`, `readJsonBody` are the helpers the neighbouring routes use.

Run `npm run typecheck -w console && npm test -w console -- app`. Expected: PASS.

- [ ] **Step 6: The run projection and the event feed**

In `console/server/runs.ts` `projectSteps`, after the `case "gate_answered": … break;` block, add:

```ts
      case "gate_returned":
        // The showrunner left this gate by "go back" (spec 2026-12-09 §3.4): it is pending again,
        // not answered, and reopens once the work upstream of it is redone. The target's row is
        // handled by the events that reopen it — its own `gate_returned` reaches it through this
        // same loop only when `revise` is false, which is the case below.
        row.status = "pending";
        delete row.endedAt; delete row.error; delete row.result;
        if (e.payload["revise"] !== true && typeof e.payload["to"] === "string") {
          const target = rows.get(e.payload["to"]);
          if (target !== undefined) { target.status = "pending"; delete target.endedAt; delete target.result; }
        }
        break;
```

Read the loop's head first: `row` is the row for `e.stepId`, and `rows` is the `Map` of rows by id; if the names differ, use the file's names.

In `console/src/components/EventFeed.tsx`, after `case "gate_answered": return …;`, add:

```tsx
    case "gate_returned":
      return `went back to ${str("to") ?? "?"}${p["revise"] === true ? " (revise first)" : ""} by ${str("by") ?? "someone"}${str("notes") !== undefined && str("notes") !== "" ? ` — ${firstLine(str("notes") ?? "")}` : ""}`;
```

Add a projection test in `console/test/runs.test.ts` beside the existing `gate_answered` projection case (read the file for its seeding helper and assertion style):

```ts
  it("a gate_returned leaves the gate it closes and an as-is target pending, and the crossed gate completed", async () => {
    // Seed: script-gate approved, casting-gate approved, audio-gate opened, then gate_returned from
    // audio-gate to script-gate with revise false. Expect steps audio-gate → "pending",
    // script-gate → "pending", casting-gate → "completed".
  });
```

Write the body in the file's own style; the three expectations are the test.

Run `npm run typecheck -w console && npm test -w console`. Expected: green.

- [ ] **Step 7: Commit**

```bash
cd ~/GitHub/Showrunner && npm run build -w engine && npm run typecheck -w console && npm test -w console && git add console/shared/types.ts console/server/gates.ts console/server/app.ts console/server/runs.ts console/src/components/EventFeed.tsx console/test/app.test.ts console/test/gates.test.ts console/test/runs.test.ts && git commit -F - <<'EOF'
console server: the go-back routes, the returnable gates and the hand-edit record

GET …/go-back?to= previews a return through the engine's planGoBack; POST
…/go-back carries it out through goBack and spawns the worker, as withdraw
does. GateView names the earlier approved gates a showrunner may return to
and the markdown artifacts edited since the step that wrote them (spec
2026-12-09 §4). The run projection and the event feed read gate_returned.

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9
EOF
```

---

### Task 3: The Gate page — the go-back control, its preview, and the hand-edit notice

**Files:**
- Modify: `console/src/pages/Gate.tsx` (state near line 344; the artifact label near line 535; the "your answer" section at lines 604-660)
- Modify: `console/src/projections.ts` (one pure function)
- Modify: `console/src/console.css` (two rules beside `.gate-answer label` at line 534)
- Test: `console/test/client/projections.test.ts`

**Interfaces:**
- Consumes from Task 2: `GateView.returnable`, `GateView.handEdits`, `GET ${base}/go-back?to=`, `POST ${base}/go-back`.
- Produces: `goBackReady(input): { ok: true } | { ok: false; reason: string }` in `projections.ts`, the one place the button's enabled condition lives.

- [ ] **Step 1: Write the failing projection test**

Append to `console/test/client/projections.test.ts` (add `goBackReady` to the import):

```ts
describe("goBackReady", () => {
  const preview = { ok: true as const, reset: ["publish-copy"], crossedGates: ["casting-gate"] };
  it("is ready only with a chosen gate, a loaded ok preview and notes", () => {
    expect(goBackReady({ to: "script-gate", notes: "fix line 12", preview })).toEqual({ ok: true });
    expect(goBackReady({ to: "", notes: "fix line 12", preview })).toEqual({ ok: false, reason: "choose the gate to go back to" });
    expect(goBackReady({ to: "script-gate", notes: "   ", preview })).toEqual({ ok: false, reason: "going back needs notes — the reopened gate shows them" });
    expect(goBackReady({ to: "script-gate", notes: "n", preview: null })).toEqual({ ok: false, reason: "reading what this would redo…" });
    expect(goBackReady({ to: "script-gate", notes: "n", preview: { ok: false, error: 'gate "x" is not approved on run r1' } })).toEqual({ ok: false, reason: 'gate "x" is not approved on run r1' });
  });
});
```

Run `npm test -w console -- projections`. Expected: FAIL (not exported).

- [ ] **Step 2: The pure function**

Append to `console/src/projections.ts`:

```ts
/** The preview the Gate page fetches before a "go back" is clicked (spec 2026-12-09 §5.1): the
 *  server's `GET …/go-back?to=` answer, or null while it is still loading. */
export type GoBackPreview = { ok: true; reset: string[]; crossedGates: string[] } | { ok: false; error: string } | null;

/** Whether the go-back button may be pressed, and if not, the one sentence that says why — printed
 *  under the button in the place the reject button prints its own reason. A function and not an
 *  expression inside the component so that the three conditions are tested here: a gate chosen, the
 *  preview loaded and ok, and notes typed. The engine refuses a return without notes, so the page
 *  does not offer one. */
export function goBackReady(input: { to: string; notes: string; preview: GoBackPreview }): { ok: true } | { ok: false; reason: string } {
  if (input.to === "") return { ok: false, reason: "choose the gate to go back to" };
  if (input.notes.trim() === "") return { ok: false, reason: "going back needs notes — the reopened gate shows them" };
  if (input.preview === null) return { ok: false, reason: "reading what this would redo…" };
  if (!input.preview.ok) return { ok: false, reason: input.preview.error };
  return { ok: true };
}
```

Run `npm test -w console -- projections`. Expected: PASS.

- [ ] **Step 3: The control on the Gate page**

In `console/src/pages/Gate.tsx`:

(a) Imports: add `goBackReady, type GoBackPreview` to the import from `"../projections.js"`.

(b) State, beside `const [busy, setBusy] = useState<"approve" | "reject" | null>(null);` — widen it to `useState<"approve" | "reject" | "go-back" | null>(null)` and add:

```tsx
  // The go-back control's three inputs (spec 2026-12-09 §5.1). `preview` is the server's answer
  // for the chosen gate, null while loading; it is refetched whenever the choice changes and
  // cleared when the choice is cleared, so the sentence under the select never describes a gate
  // other than the one in the select.
  const [goBackTo, setGoBackTo] = useState("");
  const [revise, setRevise] = useState(false);
  const [preview, setPreview] = useState<GoBackPreview>(null);
  useEffect(() => {
    if (goBackTo === "") { setPreview(null); return; }
    let live = true;
    setPreview(null);
    fetch(`${base}/go-back?to=${encodeURIComponent(goBackTo)}`)
      .then(async (res) => res.json() as Promise<GoBackPreview>)
      .then((p) => { if (live) setPreview(p); })
      .catch((err: unknown) => { if (live) setPreview({ ok: false, error: err instanceof Error ? err.message : String(err) }); });
    return () => { live = false; };
  }, [base, goBackTo]);
```

(c) The handler, after `answer()`:

```tsx
  async function goBack(): Promise<void> {
    const view = gate.data;
    if (view === null || goBackTo === "") return;
    setBusy("go-back");
    setError(null);
    setMoved(null);
    try {
      await post(`${base}/go-back`, { from: view.stepId, to: goBackTo, notes, revise, expectedAttempt: view.attempt });
      navigate(runHref);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 409 && message.includes("is open at attempt")) {
        const which = /is open at attempt (\d+)/.exec(message)?.[1];
        setMoved(`the gate moved to attempt ${which ?? "a later one"} — read it again`);
        gate.refetch();
      } else if (status === 409 && message.includes("is not open")) {
        setGone(`${message} — taking you to the run`);
        redirect.current = setTimeout(() => { navigate(runHref); }, REDIRECT_MS);
      } else {
        setError(message);
      }
    } finally {
      setBusy(null);
    }
  }
```

(d) The markup. Inside `<section className="gate-answer">`, after the `<div className="action-row">…</div>` that holds approve and reject and before `{error !== null && …}`, add:

```tsx
        {canAct && view.returnable.length > 0 && (() => {
          const ready = goBackReady({ to: goBackTo, notes, preview });
          return (
            <div className="go-back">
              <h3>go back</h3>
              <p className="quiet">
                Close this gate without answering it and reopen an earlier one. The steps between run again; the gates between keep their approvals.
              </p>
              <label htmlFor="go-back-to">to</label>
              <select id="go-back-to" value={goBackTo} disabled={busy !== null || gone !== null} onChange={(e) => { setGoBackTo(e.target.value); }}>
                <option value="">choose a gate…</option>
                {view.returnable.map((g) => <option key={g.stepId} value={g.stepId}>{g.stepId} — {g.purpose}</option>)}
              </select>
              <label className="go-back-revise">
                <input type="checkbox" checked={revise} disabled={busy !== null} onChange={(e) => { setRevise(e.target.checked); }} />
                {" "}revise with the writer and the review panel first
              </label>
              <p className="quiet">
                Unchecked, the gate reopens as it is and you edit in place. Checked, your notes go to that gate's fix agent and its re-run set before it reopens.
              </p>
              {preview !== null && preview.ok && (
                <p className="quiet go-back-preview">
                  these run again: {preview.reset.length === 0 ? "nothing — none of them has run" : preview.reset.join(", ")}
                  {preview.crossedGates.length > 0 && <>. these gates keep their approvals and are not re-asked: {preview.crossedGates.join(", ")}</>}
                </p>
              )}
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-big"
                  disabled={busy !== null || gone !== null || !ready.ok}
                  onClick={() => { void goBack(); }}
                >
                  {busy === "go-back" ? "going back…" : `go back to ${goBackTo === "" ? "…" : goBackTo}`}
                </button>
                {!ready.ok && <span className="action-reason">{ready.reason}</span>}
              </div>
            </div>
          );
        })()}
```

The notes box above is shared with reject, as §5.1 says; its placeholder gains three words: `"what is wrong, in the words the fix agent should act on. Required to reject or go back; optional to approve."`

(e) The hand-edit notice (§5.3). Where each artifact's label is drawn (`<span className="artifact-label mono">{artifact.label}</span>`, near line 535), add right after it:

```tsx
              {view.handEdits.some((h) => h.path === artifact.path) && (
                <span className="action-reason hand-edited">
                  edited after {view.handEdits.find((h) => h.path === artifact.path)!.recordedBy} wrote it — the review panel did not see this version
                </span>
              )}
```

(f) CSS, in `console/src/console.css` after the `.gate-answer label` rule:

```css
.go-back { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--line); }
.go-back h3 { margin: 0 0 0.25rem; font-size: 1rem; }
.go-back select { max-width: 100%; }
.go-back-revise { display: block; margin: 0.6rem 0 0.1rem; color: var(--text); font-size: 0.95rem; }
.hand-edited { margin-left: 0.5rem; }
```

If `--line` is not a variable the stylesheet defines, use the border variable its other dividers use (read the top of the file).

Run `npm run typecheck -w console && npm test -w console`. Expected: green. Run `npm run build -w console`. Expected: builds.

- [ ] **Step 4: Look once**

Start the dev console against the Harbor Lights fixture if the repo has a recipe for it (`console/README.md` or `package.json` scripts); otherwise skip this step and say so in the report. If it runs: seed a run parked at `audio-gate` with `script-gate` and `casting-gate` approved (the Task 2 test's seed), open the gate page, confirm the control appears under approve/reject, choose `script-gate`, and confirm the preview sentence appears and the button enables once notes are typed. One look; do not iterate on styling beyond what is broken.

- [ ] **Step 5: Commit**

```bash
cd ~/GitHub/Showrunner && npm run typecheck -w console && npm test -w console && git add console/src/pages/Gate.tsx console/src/projections.ts console/src/console.css console/test/client/projections.test.ts && git commit -F - <<'EOF'
console: the go-back control on the Gate page, with its preview and the hand-edit notice

Under approve and reject, a third group: the earlier approved gate to return
to, the shared notes box, a checkbox for revising first (off by default, Ryan's
ruling of 2026-12-09), and the preview of what will run again and which gates
keep their approvals, printed before the click. Beside an artifact edited after
the step that wrote it, one line says the review panel did not see this version
(spec 2026-12-09 §5).

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9
EOF
```

---

### Task 4 (controller): records, review and the pull request

**Files:**
- Modify: `docs/specs/2026-12-09-go-back-to-a-gate-design.md` (§8 change log, if the review amended anything)
- Create: `docs/plans/2026-12-09-go-back-to-a-gate-deferred.md` (rulings taken during execution; deferred items)

- [ ] **Step 1:** Whole-branch review (SDD final review, Opus), one fix dispatch if needed, scoped re-review.
- [ ] **Step 2:** Both suites green; the show-name grep prints nothing; the 65-step and seven-gate counts unchanged.
- [ ] **Step 3:** Push `go-back`, open the PR against `main` with the description ending in the two attribution lines. Ryan merges.
- [ ] **Step 4:** After the merge: production rebuild (`cd ~/GitHub/Showrunner-prod && git pull && npm ci && npm run build && (cd render && npm ci)`), restart the console with `--host`, confirm the gate page shows the control on s02e03's open gate.
