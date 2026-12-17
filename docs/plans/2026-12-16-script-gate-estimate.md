# Script Gate Words-and-Runtime Line Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At the script gate, one line above the script pane giving the script's word count and a rough audio-runtime estimate.

**Architecture:** Pure client change in `Gate.tsx`: the markdown pane component gains an opt-in estimate line computed from the text it already fetched; the Gate page opts in only when `stepId === "script-gate"`.

**Tech Stack:** React, vitest + testing-library (the existing `gate-page.test.tsx` harness).

**Spec:** docs/specs/2026-12-16-script-gate-estimate-design.md

## Global Constraints

- No server change, no new route, no new fetch — the line derives from the pane's own `useTextApi` data.
- The line appears ONLY when the gate view's `stepId` is exactly `"script-gate"`.
- `SECONDS_PER_WORD = 0.36`, with a comment naming the calibration: s02e01–03 mixed WAVs vs `wc -w script.md`, measured 2026-12-16, spread ±1.5%.
- Words = `text.split(/\s+/).filter(Boolean).length` (the `wc -w` rule the calibration used).
- Copy: `{words.toLocaleString("en-US")} words · ≈{minutes} min of audio`; minutes = `Math.max(1, Math.round(words * 0.36 / 60))`. An empty or whitespace-only file renders `0 words` and NO estimate.
- Suites stay green: `npm test -w console`, root `npm run typecheck`.
- Commits end `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## Review Focus

- An empty script file at the gate: the line must read `0 words` with no `≈… min` clause (pinned by the third test).
- A gate whose markdown artifact is not a script (canon-gate, outline gate): no estimate line anywhere (pinned by the second test).
- The pane's refetch-on-edit path (`version` bump): the line is derived from `file.data` in the same render, so no stale count can survive a refetch — verify the implementation computes in render, not in state.
- The thousands separator must come from `toLocaleString("en-US")`, not string surgery, so a 3-digit count has no comma.
- The existing script-gate tests assert render order (artifact before message); the new line sits inside the pane wrapper and must not break those order assertions.

---

### Task 1: The estimate line in the markdown pane

**Files:**
- Modify: `console/src/pages/Gate.tsx` (the `MarkdownArtifact` component and its one call site)
- Test: `console/test/client/gate-page.test.tsx`

**Interfaces:**
- Consumes: `GateView.stepId` (shared/types.ts), `useTextApi` (src/api.ts) — both exist.
- Produces: nothing any later task consumes (single-task plan).

- [ ] **Step 1: Write the failing tests** — append a describe `"the script gate's runtime estimate"` to `gate-page.test.tsx`, using the file's existing `mount(gateView(...))` + fetch-stub pattern (serve the artifact bytes through the same files map the refetch test uses):

```tsx
it("heads the script with its word count and a rough runtime", async () => {
  // 1,200 words at 0.36 s/word is 432 s, which rounds to 7 min.
  const text = Array.from({ length: 1200 }, (_, i) => `w${i}`).join(" ");
  // serve `text` as the script artifact's bytes, mount the default script-gate view
  // await the pane, then:
  expect(screen.getByText("1,200 words · ≈7 min of audio")).toBeTruthy();
});

it("offers no estimate at a gate that is not the script gate", async () => {
  // same markdown artifact, stepId: "canon-gate" (the file already mounts canon-gate views)
  // await the pane, then:
  expect(screen.queryByText(/min of audio/)).toBeNull();
});

it("reads 0 words and no estimate on an empty script", async () => {
  // serve "  \n  " as the script bytes at the default script-gate view
  expect(screen.getByText("0 words")).toBeTruthy();
  expect(screen.queryByText(/min of audio/)).toBeNull();
});
```

- [ ] **Step 2: Run the new tests, watch them fail**

Run: `npm test -w console -- gate-page`
Expected: the three new tests FAIL (no element with "words ·" text); every pre-existing test still passes.

- [ ] **Step 3: Implement in `console/src/pages/Gate.tsx`**

Add `const SECONDS_PER_WORD = 0.36;` with the calibration comment. Give `MarkdownArtifact` an `audioEstimate?: boolean` prop; when true and `file.data` is loaded, render before the `<Markdown>` pane:

```tsx
<p className="quiet mono">{words.toLocaleString("en-US")} words{words > 0 ? ` · ≈${minutes} min of audio` : ""}</p>
```

with `words`/`minutes` computed in render per the Global Constraints formulas. At the call site, pass `audioEstimate={view.stepId === "script-gate"}`.

- [ ] **Step 4: Run the gate tests, watch them pass**

Run: `npm test -w console -- gate-page`
Expected: PASS, all tests in the file.

- [ ] **Step 5: Full console suite and typecheck**

Run: `npm test -w console && npm run typecheck`
Expected: all test files pass (413 tests after the three new ones); typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add console/src/pages/Gate.tsx console/test/client/gate-page.test.tsx docs/specs/2026-12-16-script-gate-estimate-design.md docs/plans/2026-12-16-script-gate-estimate.md
git commit -m "feat: script gate heads the script with its word count and a rough audio runtime"
```
