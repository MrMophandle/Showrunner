# Casting Gate Legibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The casting gate shows the production editor's report and the manifest check's warnings on the page, above the answer.

**Architecture:** Console-only. The server adds `warnings: string[]` to `GateView`, filled from the run log's `script_line` events for the gate's warning step (table-driven, one row: `casting-gate` → `validate-manifest`). The Gate page renders the message inside "what the gate is about" at `casting-gate` (dropping the bottom expander there) and a warnings section when warnings exist.

**Tech Stack:** TypeScript, Express-style console server, React + vitest/jsdom/testing-library.

**Spec:** docs/specs/2026-12-18-casting-gate-legibility-design.md

## Global Constraints

- The warnings heading is exactly `what the manifest check flagged`.
- Warning lines are the `script_line` payload lines that start with `WARN ` (either stream), with that prefix stripped, from the warning step's events **since its most recent `step_started`** only.
- `GateView.warnings` is required and `[]` when no table row or no lines match.
- At `casting-gate`: the full message renders as markdown inside the `gate-artifacts` section, after the purpose line, before the artifact list; the bottom `the gate's message` expander is NOT rendered.
- At every other gate: layout unchanged (canon-gate's expander open, script-gate's closed, order per the 2026-10-15 ruling).
- No ElevenLabs call anywhere; no engine source change.

## Review Focus

- A rejected casting gate whose manifest was rebuilt: warnings from the first `validate-manifest` window must not appear at attempt 2 (covered: Task 1 two-window test).
- A run log with `script_line` events on stderr starting `WARN `: they count (covered: Task 1 stream test).
- A casting gate with zero warnings: no heading, no empty pane (covered: Task 2).
- An old run log replayed through the view (no `script_line` events at all): `warnings: []`, page renders as today minus the bottom expander.
- `canon-gate` and `script-gate` regressions: existing gate-page order tests must pass unmodified.

---

### Task 1: The server carries the manifest check's warnings

**Files:**
- Modify: `console/shared/types.ts` (GateView)
- Modify: `console/server/runs.ts` (export `sinceLastStart`)
- Modify: `console/server/gates.ts`
- Modify: `console/test/client/gate-page.test.tsx` (fixture only: `warnings: []` in the `gateView()` base object, to keep typecheck green)
- Test: `console/test/gates.test.ts`

**Interfaces:**
- Produces: `GateView.warnings: string[]`; `WARN_STEPS: Record<string, string>` module-private in gates.ts; `sinceLastStart(events, stepId)` exported from runs.ts.

- [ ] **Step 1: Write the failing tests** in `console/test/gates.test.ts`:

```ts
it("carries the manifest check's WARN lines at casting-gate, latest window only, prefix stripped", async () => {
  const { ctx, store } = await parkedAt("casting-gate", [
    { stepId: "validate-manifest", kind: "step_started", payload: {} },
    { stepId: "validate-manifest", kind: "script_line", payload: { stream: "stdout", line: "WARN  seg 3: stale warning from the first build" } },
    { stepId: "validate-manifest", kind: "step_completed", payload: { result: "MANIFEST_OK" } },
    { stepId: "validate-manifest", kind: "step_started", payload: {} },
    { stepId: "validate-manifest", kind: "script_line", payload: { stream: "stdout", line: "WARN  seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range" } },
    { stepId: "validate-manifest", kind: "script_line", payload: { stream: "stderr", line: "WARN  seg 24: a stderr warning counts too" } },
    { stepId: "validate-manifest", kind: "script_line", payload: { stream: "stdout", line: "MANIFEST_OK elevenlabs: 402 segments, 9 cast  (2 warnings to eyeball)" } },
    { stepId: "validate-manifest", kind: "step_completed", payload: { result: "MANIFEST_OK" } },
  ]);
  const v = (await gateView(ctx, store, "s02e01", "r1"))!;
  expect(v.warnings).toEqual([
    "seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range",
    "seg 24: a stderr warning counts too",
  ]);
  store.close();
});

it("carries no warnings at a gate with no warning step, and none when the step logged none", async () => {
  const outline = await parkedAt("outline-gate", [
    { stepId: "validate-manifest", kind: "script_line", payload: { stream: "stdout", line: "WARN  not this gate's business" } },
  ]);
  expect((await gateView(outline.ctx, outline.store, "s02e01", "r1"))!.warnings).toEqual([]);
  outline.store.close();
  const casting = await parkedAt("casting-gate");
  expect((await gateView(casting.ctx, casting.store, "s02e01", "r1"))!.warnings).toEqual([]);
  casting.store.close();
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd console && npx vitest run test/gates.test.ts`
Expected: FAIL — `warnings` is undefined (type error surfaces at typecheck; the runtime assertion fails on `undefined`).

- [ ] **Step 3: Implement.** `console/shared/types.ts`: add `warnings: string[]` to `GateView` with a doc comment naming the source (the warning step's latest-window `WARN ` script lines). `console/server/runs.ts`: `export` the existing `sinceLastStart`. `console/server/gates.ts`: add module-private `const WARN_STEPS: Record<string, string> = { "casting-gate": "validate-manifest" };` and a `stepWarnings(events: Event[], gateId: string): string[]` that returns `[]` with no table row, else maps `sinceLastStart(events, WARN_STEPS[gateId])` keeping `script_line` events whose `payload.line` is a string starting `"WARN "`, stripped of the prefix and trimmed. Fill `warnings: stepWarnings(events, gate.stepId)` in the returned view. `console/test/client/gate-page.test.tsx`: add `warnings: []` to the base `gateView()` fixture object.

- [ ] **Step 4: Run the tests and the suite**

Run: `cd console && npx vitest run test/gates.test.ts && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add console/shared/types.ts console/server/runs.ts console/server/gates.ts console/test/gates.test.ts console/test/client/gate-page.test.tsx docs/specs/2026-12-18-casting-gate-legibility-design.md docs/plans/2026-12-18-casting-gate-legibility.md
git commit -m "feat: the gate view carries the manifest check's warnings"
```

### Task 2: The casting gate page shows the report and the warnings

**Files:**
- Modify: `console/src/pages/Gate.tsx`
- Test: `console/test/client/gate-page.test.tsx`

**Interfaces:**
- Consumes: `GateView.warnings` from Task 1.

- [ ] **Step 1: Write the failing tests** in `console/test/client/gate-page.test.tsx` (use the existing `castingView` fixture and `mount` helper; follow the file's existing order-assertion style with `compareDocumentPosition` where order matters):

```ts
it("puts the casting gate's message on the page, inside what-the-gate-is-about, with no bottom expander", async () => {
  mount(castingView({ message: "Casting ready: Production/s02e01/tts-script.json\n\nEvery speaker has the voice you filed." }));
  const body = await screen.findByText("Every speaker has the voice you filed.");
  // inside the artifacts section, not a details element
  expect(body.closest(".gate-artifacts")).not.toBeNull();
  expect(body.closest("details")).toBeNull();
  expect(screen.queryByText(/the gate's message/)).toBeNull();
});

it("lists what the manifest check flagged, between the artifacts and the reviewers", async () => {
  mount(castingView({ warnings: ["seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range"] }));
  const heading = await screen.findByRole("heading", { name: "what the manifest check flagged" });
  expect(screen.getByText("seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range")).toBeInTheDocument();
  const artifacts = screen.getByRole("heading", { name: "what the gate is about" });
  const reviewers = screen.getByRole("heading", { name: "what the reviewers found" });
  expect(artifacts.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(heading.compareDocumentPosition(reviewers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("renders no flagged section when the manifest check flagged nothing", async () => {
  mount(castingView());
  await screen.findByText("tts-script.json — 1 lines, collapsed");
  expect(screen.queryByRole("heading", { name: "what the manifest check flagged" })).toBeNull();
});

it("keeps the script gate's message behind the bottom expander", async () => {
  mount(gateView());
  await screen.findByText(SCRIPT_LINE);
  const message = screen.getByText(MESSAGE_BODY, { exact: false });
  expect(message.closest("details")).not.toBeNull();
});
```

(The last test may already exist in the order-ruling test; if the existing tests cover it, do not duplicate — the existing tests passing unmodified is the assertion.)

- [ ] **Step 2: Run them to verify they fail**

Run: `cd console && npx vitest run test/client/gate-page.test.tsx`
Expected: the two casting assertions FAIL (message only inside `details`; no warnings section). Existing tests still pass.

- [ ] **Step 3: Implement in `Gate.tsx`.** Add `const messageUpTop = view.stepId === "casting-gate";`. In the `gate-artifacts` section, after the purpose line and before the artifact list, render `{messageUpTop && <Markdown text={view.message} className="pane" />}`. After the artifacts section, render `{view.warnings.length > 0 && (<section className="gate-warnings"><h2>what the manifest check flagged</h2><div className="gate-message-scroll"><pre className="pane mono">{view.warnings.join("\n")}</pre></div></section>)}`. Guard the bottom expander with `{!messageUpTop && (<details …/>)}`. Extend the file-header ruling comment: at `casting-gate` the message is the review material (same inversion canon-gate's exception names) and the manifest JSON is reference, so the message joins the artifacts section there and the expander is dropped as a duplicate.

- [ ] **Step 4: Run the client suite, then the whole console suite**

Run: `cd console && npx vitest run test/client/gate-page.test.tsx && npm test`
Expected: all PASS, no existing test modified (fixture line from Task 1 aside).

- [ ] **Step 5: Commit**

```bash
git add console/src/pages/Gate.tsx console/test/client/gate-page.test.tsx
git commit -m "feat: the casting gate shows the editor's report and the manifest warnings"
```
