import { describe, it, expect } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run, answerGate, withdrawApproval, goBack, planGoBack } from "../src/runner.js";
import { deriveRunState } from "../src/state.js";
import { EventLog, type Event } from "../src/events.js";
import type { Executors, Pipeline, GateStep, GuardStep, AgentStep, RunContext } from "../src/steps.js";

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "show-"));
  const fixCalls: string[] = [];
  const executors: Executors = {
    script: async () => ({ ok: true }),
    agent: async (step, ctx) => { fixCalls.push(`${step.id}:${String(ctx.results[`g:rejection`] ?? "")}`); return { ok: true, text: "fixed", toolCalls: 1 }; },
  };
  const fix: AgentStep = { kind: "agent", id: "fix", promptFile: "fix.md", model: "m", allowedTools: [], context: "fresh" };
  const before: GuardStep = { kind: "guard", id: "before", check: () => ({ pass: true }) };
  const g: GateStep = { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["before"], message: (ctx) => `Approve ${ctx.episodeId}?`, onReject: fix, maxAttempts: 2 };
  const after: GuardStep = { kind: "guard", id: "after", dependsOn: ["g"], check: () => ({ pass: true }) };
  const pipeline: Pipeline = { name: "p", steps: [before, g, after] };
  const log = new EventLog(EventLog.logPath(root, "s02e01", "r1"));
  const ctx = { runId: "r1", episodeId: "s02e01", showRoot: root };
  return { pipeline, log, ctx, executors, fixCalls };
}

describe("gates", () => {
  it("opens the gate and stops; resumes past it on approval", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    const r1 = await run({ pipeline, ctx, log, executors });
    expect(r1.status).toBe("waiting");
    if (r1.status !== "waiting") return;
    expect(r1.gate).toMatchObject({ stepId: "g", attempt: 1, message: "Approve s02e01?" });

    // Calling run again without an answer stays waiting and appends nothing new.
    const n = (await log.read()).length;
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting" });
    expect((await log.read()).length).toBe(n);

    await answerGate(log, "r1", "g", { approved: true, notes: "looks right", by: "showrunner" });
    const r2 = await run({ pipeline, ctx, log, executors });
    expect(r2).toEqual({ status: "completed" });
    const events = await log.read();
    const answered = events.find((e) => e.kind === "gate_answered");
    expect(answered?.payload).toMatchObject({ approved: true, notes: "looks right", by: "showrunner" });
    expect(typeof answered?.payload["waitedMs"]).toBe("number");
    expect(events.some((e) => e.kind === "step_completed" && e.stepId === "after")).toBe(true);
  });

  it("records the casting picks verbatim in the answer, and omits the key when none are given", async () => {
    // Spec 2026-12-11 §3.5: the manifest copy of a pick dies when tts-script rebuilds the
    // manifest, so the durable copy is the recorded answer, which the re-asked gate reads.
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: true, by: "t", picks: { Pim: "Production/s02e01/casting/pim/pim-2.wav" } });
    const answered = (await log.read()).find((e) => e.kind === "gate_answered");
    expect(answered?.payload["picks"]).toEqual({ Pim: "Production/s02e01/casting/pim/pim-2.wav" });

    const { pipeline: p2, log: log2, ctx: ctx2, executors: ex2 } = await setup();
    await run({ pipeline: p2, ctx: ctx2, log: log2, executors: ex2 });
    await answerGate(log2, "r1", "g", { approved: true, by: "t" });
    const bare = (await log2.read()).find((e) => e.kind === "gate_answered");
    expect("picks" in (bare?.payload ?? {})).toBe(false);
  });

  it("on rejection runs the fix agent with the notes, then reopens the gate as attempt 2", async () => {
    const { pipeline, log, ctx, executors, fixCalls } = await setup();
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "scene two is flat" });
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(fixCalls).toEqual(["fix:scene two is flat"]);
  });

  it("fails the gate when rejections exceed maxAttempts", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "no" });
    await run({ pipeline, ctx, log, executors }); // attempt 2 opens
    await answerGate(log, "r1", "g", { approved: false, notes: "still no" });
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toEqual({ status: "failed", stepId: "g", error: "rejected 2 times" });
    const events = await log.read();
    expect(events.some((e) => e.kind === "step_skipped" && e.stepId === "after")).toBe(true);
  });

  it("defaults the attempt cap to 10, and fails once those ten rejections are spent", async () => {
    const { log, ctx, executors } = await setup();
    const g: GateStep = { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", message: () => "Approve?" };
    const pipeline: Pipeline = { name: "p", steps: [g] };

    for (let attempt = 1; attempt <= 10; attempt++) {
      const r = await run({ pipeline, ctx, log, executors });
      expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt } });
      await answerGate(log, "r1", "g", { approved: false, notes: `no ${attempt}` });
    }
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "failed", stepId: "g", error: "rejected 10 times" });
    const events = await log.read();
    expect(events.filter((e) => e.kind === "gate_opened")).toHaveLength(10);
    expect(events.at(-1)?.kind).toBe("run_finished");
  });

  it("refuses to answer with a run id the log does not belong to", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    await expect(answerGate(log, "r2", "g", { approved: true })).rejects.toThrow(/run id mismatch/);
    expect((await log.read()).some((e) => e.kind === "gate_answered")).toBe(false);
  });

  it("refuses to answer a gate that is not open", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    await expect(answerGate(log, "r1", "after", { approved: true })).rejects.toThrow(/not open/);
  });

  it("resumes at the open gate after a restart, from the log alone", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    // A "restart": a fresh EventLog object over the same file, nothing in memory.
    const fresh = new EventLog(log.path);
    const r = await run({ pipeline, ctx, log: fresh, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 1 } });
    await answerGate(fresh, "r1", "g", { approved: true });
    expect(await run({ pipeline, ctx, log: fresh, executors })).toEqual({ status: "completed" });
  });

  it("reopens after a rejection even when the clock stepped back between open and answer", async () => {
    const { pipeline, log, ctx, executors, fixCalls } = await setup();
    await mkdir(path.dirname(log.path), { recursive: true });
    const lines = [
      { ts: "2026-01-01T10:00:00.000Z", runId: "r1", kind: "run_started", payload: { pipeline: "p", episodeId: "s02e01" } },
      { ts: "2026-01-01T10:00:01.000Z", runId: "r1", stepId: "before", kind: "step_started", payload: { kind: "guard" } },
      { ts: "2026-01-01T10:00:02.000Z", runId: "r1", stepId: "before", kind: "step_completed", payload: { result: null } },
      { ts: "2026-01-01T10:00:05.000Z", runId: "r1", stepId: "g", kind: "gate_opened", payload: { attempt: 1, message: "Approve s02e01?" } },
      { ts: "2026-01-01T10:00:03.000Z", runId: "r1", stepId: "g", kind: "gate_answered", payload: { approved: false, notes: "redo", attempt: 1, waitedMs: 0 } },
    ];
    await writeFile(log.path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(fixCalls).toEqual(["fix:redo"]);
  });

  it("does not re-run a fix agent the log already shows completed", async () => {
    const { pipeline, log, ctx, executors, fixCalls } = await setup();
    await mkdir(path.dirname(log.path), { recursive: true });
    const lines = [
      { ts: "2026-01-01T10:00:00.000Z", runId: "r1", kind: "run_started", payload: { pipeline: "p", episodeId: "s02e01" } },
      { ts: "2026-01-01T10:00:01.000Z", runId: "r1", stepId: "before", kind: "step_started", payload: { kind: "guard" } },
      { ts: "2026-01-01T10:00:02.000Z", runId: "r1", stepId: "before", kind: "step_completed", payload: { result: null } },
      { ts: "2026-01-01T10:00:03.000Z", runId: "r1", stepId: "g", kind: "gate_opened", payload: { attempt: 1, message: "Approve s02e01?" } },
      { ts: "2026-01-01T10:00:04.000Z", runId: "r1", stepId: "g", kind: "gate_answered", payload: { approved: false, notes: "redo", attempt: 1, waitedMs: 0 } },
      { ts: "2026-01-01T10:00:05.000Z", runId: "r1", stepId: "fix", kind: "step_started", payload: { kind: "agent", rejectionOf: "g", attempt: 1 } },
      { ts: "2026-01-01T10:00:06.000Z", runId: "r1", stepId: "fix", kind: "step_completed", payload: { result: "fixed", toolCalls: 1 } },
    ];
    await writeFile(log.path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(fixCalls).toEqual([]);
    const events = await log.read();
    expect(events.filter((e) => e.kind === "step_started" && e.stepId === "fix")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ kind: "gate_opened", stepId: "g" });
  });

  it("runs the fix agent again for a later rejection, even though an earlier one completed", async () => {
    const { log, ctx, executors, fixCalls } = await setup();
    const fix: AgentStep = { kind: "agent", id: "fix", promptFile: "fix.md", model: "m", allowedTools: [], context: "fresh" };
    const g: GateStep = { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", message: () => "Approve?", onReject: fix, maxAttempts: 4 };
    const pipeline: Pipeline = { name: "p", steps: [g] };

    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "first pass" });
    await run({ pipeline, ctx, log, executors });
    expect(fixCalls).toEqual(["fix:first pass"]);

    // The second rejection is appended after the first fix agent's step_completed, so the
    // completed-agent check looks only at what follows it and the agent runs again.
    await answerGate(log, "r1", "g", { approved: false, notes: "second pass" });
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 3 } });
    expect(fixCalls).toEqual(["fix:first pass", "fix:second pass"]);
  });

  it("never opens a gate whose dependency failed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "show-"));
    const dep: GuardStep = { kind: "guard", id: "dep", check: () => ({ pass: false, message: "nope" }) };
    const g: GateStep = { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["dep"], message: () => "Approve?" };
    const after: GuardStep = { kind: "guard", id: "after", dependsOn: ["g"], check: () => ({ pass: true }) };
    const log = new EventLog(EventLog.logPath(root, "s02e01", "r1"));
    const r = await run({ pipeline: { name: "p", steps: [dep, g, after] }, ctx: { runId: "r1", episodeId: "s02e01", showRoot: root }, log, executors: { script: async () => ({ ok: true }), agent: async () => ({ ok: true, text: "", toolCalls: 0 }) } });
    expect(r).toEqual({ status: "failed", stepId: "dep", error: "nope" });
    const events = await log.read();
    expect(events.some((e) => e.kind === "gate_opened")).toBe(false);
    expect(events.filter((e) => e.kind === "step_skipped").map((e) => [e.stepId, e.payload["reason"]])).toEqual([
      ["g", "dependency failed: dep"],
      ["after", "dependency skipped: g"],
    ]);
  });

  it("refuses an answer whose expectedAttempt is not the open attempt, and names both", async () => {
    const { pipeline, log, ctx, executors } = await setup();
    await run({ pipeline, ctx, log, executors });
    await expect(answerGate(log, "r1", "g", { approved: true, by: "t", expectedAttempt: 2 })).rejects.toThrow('gate "g" is open at attempt 1, not 2');
    await answerGate(log, "r1", "g", { approved: true, by: "t", expectedAttempt: 1 });
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "completed" });
  });
  it("names an empty log plainly", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "show-"));
    const log = new EventLog(EventLog.logPath(root, "s02e01", "r9"));
    await expect(answerGate(log, "r9", "g", { approved: true })).rejects.toThrow(/^no run in the log at /);
  });
});

describe("rerunOnReject", () => {
  async function rerunSetup() {
    const root = await mkdtemp(path.join(tmpdir(), "show-"));
    const calls: string[] = [];
    const executors: Executors = {
      script: async (step) => { calls.push(step.id); return { ok: true, result: `${step.id} ok` }; },
      agent: async (step) => { calls.push(step.id); return { ok: true, text: "done", toolCalls: 1 }; },
    };
    const steps: Pipeline["steps"] = [
      { kind: "script", id: "make", argv: () => ["true"] },
      { kind: "agent", id: "review", dependsOn: ["make"], promptFile: "r.md", model: "m", allowedTools: [], context: "fresh" },
      { kind: "script", id: "side", argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["review", "side"], message: () => "ok?", maxAttempts: 3,
        onReject: { kind: "agent", id: "fix", promptFile: "f.md", model: "m", allowedTools: [], context: "fresh" },
        rerunOnReject: ["make"] },
      { kind: "script", id: "after", dependsOn: ["g"], argv: () => ["true"] },
    ];
    const pipeline: Pipeline = { name: "p", steps };
    const log = new EventLog(EventLog.logPath(root, "s02e01", "r1"));
    const ctx = { runId: "r1", episodeId: "s02e01", showRoot: root };
    return { pipeline, log, ctx, executors, calls };
  }

  it("re-runs the named steps and their dependents after the fix agent, then reopens the gate", async () => {
    const { pipeline, log, ctx, executors, calls } = await rerunSetup();
    await run({ pipeline, ctx, log, executors });
    expect(calls).toEqual(["make", "review", "side"]);
    await answerGate(log, "r1", "g", { approved: false, notes: "again" });
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    // fix first, then make and review again; side is not downstream of make and does not re-run
    expect(calls).toEqual(["make", "review", "side", "fix", "make", "review"]);
    const events = await log.read();
    const resets = events.filter((e) => e.kind === "step_reset").map((e) => [e.stepId, e.payload["by"]]);
    expect(resets).toEqual([["make", "g"], ["review", "g"]]);
    // the re-executions are new step_started events following the old ones, per the resume contract
    expect(events.filter((e) => e.kind === "step_started" && e.stepId === "make")).toHaveLength(2);
    // the gate itself is never reset
    expect(events.some((e) => e.kind === "step_reset" && e.stepId === "g")).toBe(false);
  });

  it("records the reset once per rejection: a crash after the resets does not reset again", async () => {
    const { pipeline, log, ctx, executors, calls } = await rerunSetup();
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "again" });
    // Simulate the crash: run once, then truncate the log to just after the two step_reset events.
    await run({ pipeline, ctx, log, executors });
    const events = await log.read();
    const lastReset = events.map((e) => e.kind).lastIndexOf("step_reset");
    const { writeFile: wf } = await import("node:fs/promises");
    await wf(log.path, events.slice(0, lastReset + 1).map((e) => JSON.stringify(e)).join("\n") + "\n");
    calls.length = 0;
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(calls).toEqual(["make", "review"]);
    expect((await log.read()).filter((e) => e.kind === "step_reset")).toHaveLength(2);
  });

  it("reopens without resetting when the closure is empty (the named step is downstream of the gate)", async () => {
    const { log, ctx, executors, calls } = await rerunSetup();
    const pipeline: Pipeline = { name: "p", steps: [
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", message: () => "ok?", rerunOnReject: ["after"] },
      { kind: "script", id: "after", dependsOn: ["g"], argv: () => ["true"] },
    ] };
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "no" });
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(calls).toEqual([]);
    expect((await log.read()).some((e) => e.kind === "step_reset")).toBe(false);
  });

  it("resets at once when the gate has no fix agent", async () => {
    const { log, ctx, executors, calls } = await rerunSetup();
    const pipeline: Pipeline = { name: "p", steps: [
      { kind: "script", id: "make", argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["make"], message: () => "ok?", rerunOnReject: ["make"] },
    ] };
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "no" });
    await run({ pipeline, ctx, log, executors });
    expect(calls).toEqual(["make", "make"]);
  });
  it("renders a messageFile gate through RunOptions.renderGateMessage, and fails the gate without one", async () => {
    const pipeline: Pipeline = { name: "p", steps: [{ kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", messageFile: "outline-gate.gate.md" } satisfies GateStep] };

    // No renderer: the gate fails rather than opening with a message the showrunner cannot read.
    const bare = await setup();
    expect(await run({ pipeline, ctx: bare.ctx, log: bare.log, executors: bare.executors })).toEqual({
      status: "failed", stepId: "g", error: 'gate "g": messageFile needs RunOptions.renderGateMessage',
    });
    expect((await bare.log.read()).some((e) => e.kind === "gate_opened")).toBe(false);

    const renderGateMessage = async (file: string, c: RunContext): Promise<string> => `rendered:${file}:${c.episodeId}`;
    const { log, ctx, executors } = await setup();
    const r = await run({ pipeline, ctx, log, executors, renderGateMessage });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 1, message: "rendered:outline-gate.gate.md:s02e01" } });
    expect((await log.read()).find((e) => e.kind === "gate_opened")?.payload["message"]).toBe("rendered:outline-gate.gate.md:s02e01");
  });

  it("fails the gate when its messageFile does not render", async () => {
    const pipeline: Pipeline = { name: "p", steps: [{ kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", messageFile: "hole.gate.md" } satisfies GateStep] };
    const { log, ctx, executors } = await setup();
    const renderGateMessage = async (): Promise<string> => { throw new Error('{{results.missing}}: no result for step "missing"'); };
    const r = await run({ pipeline, ctx, log, executors, renderGateMessage });
    expect(r).toEqual({ status: "failed", stepId: "g", error: 'gate "g": hole.gate.md did not render: {{results.missing}}: no result for step "missing"' });
    expect((await log.read()).some((e) => e.kind === "gate_opened")).toBe(false);
  });

  it("records the fix agent's output hashes on its completion", async () => {
    const { log, ctx, executors } = await setup();
    const fix: AgentStep = { kind: "agent", id: "fix", promptFile: "fix.md", model: "m", allowedTools: [], context: "fresh", outputs: ["draft.md"] };
    const pipeline: Pipeline = { name: "p", steps: [{ kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", message: () => "?", onReject: fix }] };
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: false, notes: "n" });
    await writeFile(path.join(ctx.showRoot, "draft.md"), "edited by the fix agent");
    await run({ pipeline, ctx, log, executors });
    const done = (await log.read()).find((e) => e.kind === "step_completed" && e.stepId === "fix");
    expect(typeof (done?.payload["outputHashes"] as Record<string, unknown>)["draft.md"]).toBe("string");
  });
});

describe("withdrawApproval", () => {
  async function withdrawSetup() {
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
    ] };
    const log = new EventLog(EventLog.logPath(root, "s02e01", "r1"));
    const ctx = { runId: "r1", episodeId: "s02e01", showRoot: root };
    return { pipeline, log, ctx, executors, calls };
  }

  it("rejects an approved gate after the fact: downstream work is reset, the fix agent runs, the gate reopens at the next attempt", async () => {
    const { pipeline, log, ctx, executors, calls } = await withdrawSetup();
    await run({ pipeline, ctx, log, executors });
    await answerGate(log, "r1", "g", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g2" } });
    await answerGate(log, "r1", "g2", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "completed" });
    expect(calls).toEqual(["make", "after", "last"]);
    const reset = await withdrawApproval(pipeline, log, "r1", "g", { notes: "scene two is wrong after all", by: "t" });
    expect(reset).toEqual(["after", "last"]);
    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    expect(calls.slice(3)).toEqual(["fix:scene two is wrong after all", "make"]);
    const events = await log.read();
    const answers = events.filter((e) => e.kind === "gate_answered" && e.stepId === "g");
    expect(answers[1]?.payload).toMatchObject({ approved: false, notes: "scene two is wrong after all", by: "t", withdrawn: true, attempt: 1 });
    expect(events.filter((e) => e.kind === "step_reset").map((e) => [e.stepId, e.payload["by"]])).toEqual(expect.arrayContaining([["after", "withdraw:g"], ["last", "withdraw:g"], ["make", "g"]]));
    expect(events.some((e) => e.kind === "step_reset" && e.stepId === "g2")).toBe(false);
    expect(events.filter((e) => e.kind === "run_resumed")).toHaveLength(1);
    // g2's approval survives untouched: once g is re-approved, g2 does not ask again
    await answerGate(log, "r1", "g", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "completed" });
    expect(calls.slice(5)).toEqual(["after", "last"]);
  });

  it("refuses a gate that is not approved, a run with an open gate, and a wrong run id", async () => {
    const { pipeline, log, ctx, executors } = await withdrawSetup();
    await run({ pipeline, ctx, log, executors });
    await expect(withdrawApproval(pipeline, log, "r1", "g", { notes: "n", by: "t" })).rejects.toThrow(/gate "g" is open; answer it instead/);
    await answerGate(log, "r1", "g", { approved: false, notes: "no", by: "t" });
    await expect(withdrawApproval(pipeline, log, "r1", "g", { notes: "n", by: "t" })).rejects.toThrow(/gate "g" is not approved/);
    await expect(withdrawApproval(pipeline, log, "r2", "g", { notes: "n", by: "t" })).rejects.toThrow(/run id mismatch/);
  });
});

describe("goBack", () => {
  /** make → g → after → g2 → last → g3. `g` has a fix agent and re-runs `make` on rejection, so a
   *  revise return exercises the whole rejection path; `g2` is the crossed gate; `g3` is where the
   *  showrunner stands when they go back. */
  function goBackPipeline(): Pipeline {
    return { name: "p", steps: [
      { kind: "script", id: "make", argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g", dependsOn: ["make"], message: () => "ok?", rerunOnReject: ["make"], onReject: { kind: "agent", id: "fix", promptFile: "f.md", model: "m", allowedTools: [], context: "fresh" } },
      { kind: "script", id: "after", dependsOn: ["g"], argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g2", dependsOn: ["after"], message: () => "ok2?" },
      { kind: "script", id: "last", dependsOn: ["g2"], argv: () => ["true"] },
      { kind: "gate", purpose: "Approve the work, or reject it with notes.", id: "g3", dependsOn: ["last"], message: () => "ok3?", maxAttempts: 5 },
    ] };
  }

  async function goBackSetup() {
    const root = await mkdtemp(path.join(tmpdir(), "show-"));
    const calls: string[] = [];
    const executors: Executors = {
      script: async (step) => { calls.push(step.id); return { ok: true }; },
      agent: async (step, ctx) => { calls.push(`${step.id}:${String(ctx.results["g:rejection"] ?? "")}`); return { ok: true, text: "fixed", toolCalls: 1 }; },
    };
    const pipeline = goBackPipeline();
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

  it("as is: resets the work downstream of the target, reopens the target at once with the notes, re-asks the crossed gate with the previous answer named, and later reopens the gate it left as the next attempt", async () => {
    const { pipeline, log, ctx, executors, calls } = await goBackSetup();
    const result = await goBack(pipeline, log, "r1", "g3", "g", { notes: "scene two reads wrong aloud", by: "t", revise: false, expectedAttempt: 1 }, ctx.showRoot);
    expect(result).toEqual({ reset: ["after", "last"], crossedGates: ["g2"], agents: [], sweeps: [] });
    const events = await log.read();
    expect(events.filter((e) => e.kind === "step_reset").map((e) => [e.stepId, e.payload["by"]])).toEqual([["after", "goback:g3"], ["last", "goback:g3"]]);
    const returned = events.filter((e) => e.kind === "gate_returned");
    expect(returned).toHaveLength(1);
    expect(returned[0]).toMatchObject({ stepId: "g3", payload: { to: "g", notes: "scene two reads wrong aloud", by: "t", revise: false, attempt: 1, crossedGates: ["g2"] } });
    expect(events.filter((e) => e.kind === "gate_answered" && e.stepId === "g")).toHaveLength(1);
    expect(events.some((e) => e.kind === "step_reset" && (e.stepId === "g" || e.stepId === "g2" || e.stepId === "g3"))).toBe(false);

    const r = await run({ pipeline, ctx, log, executors });
    expect(r).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    if (r.status !== "waiting") return;
    expect(r.gate.message).toBe("Returned here from g3 by t: scene two reads wrong aloud\n\nok?");
    expect(calls).toEqual(["make", "after", "last"]); // no fix agent, nothing re-run yet

    // The crossed gate is re-asked on the way forward (spec 2026-12-11 §2), with the previous
    // answer named so an unchanged decision is one click.
    await answerGate(log, "r1", "g", { approved: true, by: "t", expectedAttempt: 2 });
    const r2 = await run({ pipeline, ctx, log, executors });
    expect(r2).toMatchObject({ status: "waiting", gate: { stepId: "g2", attempt: 2 } });
    if (r2.status !== "waiting") return;
    expect(r2.gate.message).toBe(
      "This gate is asked again on the way forward, after the return from g3 to g by t: scene two reads wrong aloud\n"
      + "You approved this gate before the return (attempt 1). Approve it again to continue, or answer differently if the redone work changed your mind.\n\nok2?");
    expect(calls).toEqual(["make", "after", "last", "after"]);

    await answerGate(log, "r1", "g2", { approved: true, by: "t", expectedAttempt: 2 });
    const r3 = await run({ pipeline, ctx, log, executors });
    expect(r3).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 2, message: "ok3?" } });
    expect(calls).toEqual(["make", "after", "last", "after", "last"]);
    expect((await log.read()).filter((e) => e.kind === "gate_opened" && e.stepId === "g2")).toHaveLength(2);
    // Answering the re-asked gate settles its record, as answering the target settles `:returned`.
    expect(deriveRunState(await log.read()).results["g2:reasked"]).toBeUndefined();
  });

  it("replays a return recorded before crossedGates existed as it was recorded: the crossed gate keeps its approval and is walked past", async () => {
    const { pipeline, log, ctx, executors } = await goBackSetup();
    // A log the 2026-12-09 engine wrote: the resets and a gate_returned with no crossedGates key.
    for (const id of ["after", "last"]) await log.append({ runId: "r1", stepId: id, kind: "step_reset", payload: { by: "goback:g3" } });
    await log.append({ runId: "r1", stepId: "g3", kind: "gate_returned", payload: { to: "g", notes: "old", by: "t", revise: false, attempt: 1 } });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    await answerGate(log, "r1", "g", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 2 } });
    expect((await log.read()).filter((e) => e.kind === "gate_opened" && e.stepId === "g2")).toHaveLength(1);
  });

  it("revise: answers the target as a withdrawn rejection carrying the origin, so the fix agent and the re-run set run before it reopens", async () => {
    const { pipeline, log, ctx, executors, calls } = await goBackSetup();
    await goBack(pipeline, log, "r1", "g3", "g", { notes: "rewrite scene two", by: "t", revise: true }, ctx.showRoot);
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

  it("refuses: a wrong run id, a closed or different gate, a stale attempt, a non-gate target, a target not upstream, empty notes, and an empty log", async () => {
    const { pipeline, log, ctx, executors } = await goBackSetup();
    const ok = { notes: "n", by: "t", revise: false };
    await expect(goBack(pipeline, log, "r2", "g3", "g", ok, ctx.showRoot)).rejects.toThrow(/run id mismatch/);
    await expect(goBack(pipeline, log, "r1", "g2", "g", ok, ctx.showRoot)).rejects.toThrow(/gate "g2" is not open on run r1/);
    await expect(goBack(pipeline, log, "r1", "g3", "g", { ...ok, expectedAttempt: 7 }, ctx.showRoot)).rejects.toThrow(/gate "g3" is open at attempt 1, not 7/);
    await expect(goBack(pipeline, log, "r1", "g3", "make", ok, ctx.showRoot)).rejects.toThrow(/"make" is not a gate of this pipeline/);
    await expect(goBack(pipeline, log, "r1", "g3", "g3", ok, ctx.showRoot)).rejects.toThrow(/gate "g3" is not upstream of gate "g3"/);
    await expect(goBack(pipeline, log, "r1", "g3", "g", { ...ok, notes: "   " }, ctx.showRoot)).rejects.toThrow(/notes are required to go back/);
    // Nothing was written by any refusal.
    expect((await log.read()).some((e) => e.kind === "gate_returned" || e.kind === "step_reset")).toBe(false);

    // A fresh run where g was rejected and reopened after its fix: the showrunner stands at g, and
    // from g there is no earlier gate, so naming g itself is refused as not upstream. The "not
    // approved" refusal is covered by the pure planGoBack test below, because no run reaches it.
    const root2 = await mkdtemp(path.join(tmpdir(), "show-"));
    const log2 = new EventLog(EventLog.logPath(root2, "s02e01", "r1"));
    const ctx2 = { ...ctx, showRoot: root2 };
    await run({ pipeline, ctx: ctx2, log: log2, executors });
    await answerGate(log2, "r1", "g", { approved: false, notes: "no", by: "t" });
    expect(await run({ pipeline, ctx: ctx2, log: log2, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    await expect(goBack(pipeline, log2, "r1", "g", "g", ok, ctx2.showRoot)).rejects.toThrow(/not upstream/);
    // An empty log is refused before anything is read from it.
    const empty = new EventLog(EventLog.logPath(root2, "s02e01", "r9"));
    await expect(goBack(pipeline, empty, "r9", "g3", "g", ok, ctx2.showRoot)).rejects.toThrow(/no run in the log/);
  });

  it("after a withdrawal reopens g2, allows the approved upstream gate g and refuses the downstream gate g3 as not upstream", async () => {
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

  it("planGoBack refuses a target whose last answer is a rejection, and one already reopened by a return", () => {
    // The "not approved" refusal (spec 2026-12-09 §3.2 item 7) is defensive: a target whose last
    // gate event is a rejection or a return is itself open or running, so no gate downstream of it
    // can be open through run(). planGoBack is pure, so this test hands it constructed events.
    const pipeline = goBackPipeline();
    const ev = (kind: Event["kind"], stepId: string | undefined, payload: Record<string, unknown> = {}): Event =>
      ({ ts: "2026-12-09T00:00:00.000Z", runId: "r1", ...(stepId ? { stepId } : {}), kind, payload });
    const base = [ev("run_started", undefined), ev("step_completed", "make", { result: "ok" })];
    // The last answer on g is a rejection while g3 is (artificially) open.
    const rejected = [...base,
      ev("gate_opened", "g", { attempt: 1, message: "ok?" }), ev("gate_answered", "g", { approved: false, notes: "no", attempt: 1 }),
      ev("gate_opened", "g3", { attempt: 1, message: "ok3?" })];
    expect(planGoBack(pipeline, rejected, "g3", "g")).toEqual({ ok: false, error: 'gate "g" is not approved on run r1' });
    // g was approved, then an as-is return to g was taken, and g3 is (artificially) open again: a
    // second return to g is refused the same way.
    const returned = [...base,
      ev("gate_opened", "g", { attempt: 1, message: "ok?" }), ev("gate_answered", "g", { approved: true, attempt: 1 }),
      ev("gate_opened", "g3", { attempt: 1, message: "ok3?" }),
      ev("gate_returned", "g3", { to: "g", notes: "n", by: "t", revise: false, attempt: 1 }),
      ev("gate_opened", "g3", { attempt: 2, message: "ok3?" })];
    expect(planGoBack(pipeline, returned, "g3", "g")).toEqual({ ok: false, error: 'gate "g" is not approved on run r1' });
  });

  it("counts rejections, not opens, towards maxAttempts: a return does not spend the gate's only rejection", async () => {
    // g3 with maxAttempts 2 and a fix agent. It opens at attempt 1, the showrunner returns from it
    // to g, and it reopens at attempt 2. Under the cap that counted opens, that one rejection
    // would have failed g3 as "rejected 2 times"; the cap counts rejections, so it does not.
    const base = goBackPipeline();
    const pipeline: Pipeline = { name: "p", steps: base.steps.map((s) => s.id === "g3"
      ? { ...(s as GateStep), maxAttempts: 2, onReject: { kind: "agent", id: "fix3", promptFile: "f3.md", model: "m", allowedTools: [], context: "fresh" } }
      : s) };
    const { log, ctx, executors, calls } = await goBackSetup();
    await goBack(pipeline, log, "r1", "g3", "g", { notes: "back", by: "t", revise: false }, ctx.showRoot);
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g", attempt: 2 } });
    await answerGate(log, "r1", "g", { approved: true, by: "t" });
    // The crossed gate is re-asked on the way forward; its re-approval costs nothing toward any cap.
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g2", attempt: 2 } });
    await answerGate(log, "r1", "g2", { approved: true, by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 2 } });

    await answerGate(log, "r1", "g3", { approved: false, notes: "first", by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 3 } });
    expect(calls.filter((c) => c.startsWith("fix3"))).toHaveLength(1);

    await answerGate(log, "r1", "g3", { approved: false, notes: "second", by: "t" });
    expect(await run({ pipeline, ctx, log, executors })).toEqual({ status: "failed", stepId: "g3", error: "rejected 2 times" });
  });

  it("the sweep: deletes reset steps' derived files before any event, spares what is not listed, and a derived that cannot be computed aborts with nothing written", async () => {
    // `after` declares derived — a file and a directory — under the show root; `kept.txt` sits
    // beside them unlisted, the hand-made case, and survives (spec 2026-12-11 §3.3–§3.4).
    const base = goBackPipeline();
    const withDerived: Pipeline = { name: "p", steps: base.steps.map((s) => s.id === "after"
      ? { ...s, derived: async () => ["made/derived.txt", "made/segments"] } : s) };
    const { log, ctx, executors } = await goBackSetup();
    const made = path.join(ctx.showRoot, "made");
    await mkdir(path.join(made, "segments"), { recursive: true });
    await writeFile(path.join(made, "derived.txt"), "stale");
    await writeFile(path.join(made, "segments", "0001.wav"), "stale");
    await writeFile(path.join(made, "kept.txt"), "hand-made");

    expect(planGoBack(withDerived, await log.read(), "g3", "g")).toMatchObject({ ok: true, sweeps: ["after"] });
    const result = await goBack(withDerived, log, "r1", "g3", "g", { notes: "redo it", by: "t", revise: false }, ctx.showRoot);
    expect(result).toEqual({ reset: ["after", "last"], crossedGates: ["g2"], agents: [], sweeps: ["after"] });
    await expect(stat(path.join(made, "derived.txt"))).rejects.toThrow();
    await expect(stat(path.join(made, "segments"))).rejects.toThrow();
    expect(await readFile(path.join(made, "kept.txt"), "utf8")).toBe("hand-made");

    // A derived that throws aborts the return before any event: the gate is still open at the
    // same attempt and a second click is the recovery.
    const { log: log2, ctx: ctx2, executors: executors2 } = await goBackSetup();
    const throwing: Pipeline = { name: "p", steps: base.steps.map((s) => s.id === "after"
      ? { ...s, derived: async () => { throw new Error("cannot list"); } } : s) };
    const before = (await log2.read()).length;
    await expect(goBack(throwing, log2, "r1", "g3", "g", { notes: "n", by: "t", revise: false }, ctx2.showRoot)).rejects.toThrow(/cannot list/);
    expect((await log2.read()).length).toBe(before);
    expect(await run({ pipeline: throwing, ctx: ctx2, log: log2, executors: executors2 })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 1 } });
  });

  it("the sweep's fence: a derived path that escapes the show root aborts the return with nothing deleted and nothing written", async () => {
    // The derived list can be built from agent-written data and feeds a recursive forced delete,
    // so a path resolving outside the show root is refused by name. The refusal comes before any
    // deletion — the in-root sibling the same step declares must survive the aborted return.
    const base = goBackPipeline();
    const { log, ctx, executors } = await goBackSetup();
    await writeFile(path.join(ctx.showRoot, "inside.txt"), "generated");
    const outside = path.join(ctx.showRoot, "..", `outside-${path.basename(ctx.showRoot)}.txt`);
    await writeFile(outside, "not yours");
    const escaping: Pipeline = { name: "p", steps: base.steps.map((s) => s.id === "after"
      ? { ...s, derived: async () => ["inside.txt", `../${path.basename(outside)}`] } : s) };
    const before = (await log.read()).length;
    await expect(goBack(escaping, log, "r1", "g3", "g", { notes: "n", by: "t", revise: false }, ctx.showRoot))
      .rejects.toThrow(/escapes the show root and nothing was deleted/);
    expect((await log.read()).length).toBe(before);
    expect(await readFile(path.join(ctx.showRoot, "inside.txt"), "utf8")).toBe("generated");
    expect(await readFile(outside, "utf8")).toBe("not yours");
    await rm(outside, { force: true });
    expect(await run({ pipeline: escaping, ctx, log, executors })).toMatchObject({ status: "waiting", gate: { stepId: "g3", attempt: 1 } });
  });

  it("planGoBack agrees with goBack and writes nothing", async () => {
    const { pipeline, log, ctx } = await goBackSetup();
    const before = (await log.read()).length;
    const plan = planGoBack(pipeline, await log.read(), "g3", "g");
    expect(plan).toEqual({ ok: true, reset: ["after", "last"], crossedGates: ["g2"], agents: [], sweeps: [] });
    expect((await log.read()).length).toBe(before);
    expect(planGoBack(pipeline, await log.read(), "g2", "g")).toEqual({ ok: false, error: 'gate "g2" is not open on run r1' });
    expect(planGoBack(pipeline, await log.read(), "g3", "nope")).toEqual({ ok: false, error: '"nope" is not a gate of this pipeline' });
    const real = await goBack(pipeline, log, "r1", "g3", "g", { notes: "n", by: "t", revise: false }, ctx.showRoot);
    expect(real).toEqual({ reset: (plan as { reset: string[] }).reset, crossedGates: (plan as { crossedGates: string[] }).crossedGates, agents: (plan as { agents: string[] }).agents, sweeps: [] });
  });
});
