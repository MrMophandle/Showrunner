# Script-check names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two changes to the script-gate check after s02e05's gate on 2026-12-28 showed fourteen identical rows and a confirm saying "14 speakers or presets that are not ready" for one man tagged `[GROTHER]` in fourteen paragraphs: the Gate page shows one row per name with the paragraph count and the confirm counts names, and a `"no-entry"` finding whose tag is the trailing words of exactly one cast entry's name says so and names the entry.

**Architecture:** The server route keeps one finding per tagged paragraph; the speaker finding gains an optional `suggest` computed in `scriptFindings` from the cast index. The client gains a pure projection `standingFindings(findings)` that groups findings into rows with a `paragraphs` count; the Gate page renders rows from it, counts the approve confirm from it, and renders the suggestion line without an Add button. The lookup rule (`castKey`) does not change.

**Tech Stack:** TypeScript strict/ESM, vitest, React + react-router (client tests with testing-library), Hono.

**Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md` §5.7, the two bullets "One row per name, not per paragraph" and "A tag that is part of a name", and the "Where it lives" paragraph, all amended 2026-12-28. Rulings R-20 and R-21 in `docs/plans/2026-12-26-over-fx-mark-deferred.md` are what this plan builds.

## Global Constraints

- No show's name in `engine/`, `scripts/`, `render/`, `tools/`, `console/`: this grep must print no hit that main does not already print (ruling R-02 of the deferred record; main prints 98 as of f0aa8fc) — `grep -rniwE 'dead ?light|deadlight|sarn|sable|opha|cricket|remo|trent|ilvaren|coalvane|the mute|ansa|mardo' engine/ scripts/ render/ tools/ console/ --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=show-data --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.pytest_cache --exclude-dir=public`. Fixtures use Harbor Lights (Vale, the Warden, Dock Hand Pim, Maeve, the Gull, Harbor). The spec's `[GROTHER]` / `Ernie Grother` example is a Dead Light name and must not appear in code, tests or comments.
- `castKey` and every lookup rule stay as they are (R-21): a tag resolves to an entry only by key, `the-` plus key, or an entry whose name slugs the same.
- `suggest` (spec §5.7): on a `"no-entry"` finding only, the `name` of the one index entry whose `slugName(name)` ends with `"-" + slugName(tag)`; when zero or more than one entry ends that way the finding has no `suggest` key at all (not `suggest: undefined`). A `"no-voice"` finding never carries it.
- Grouping (spec §5.7): speaker findings group by `tag.toLowerCase()`; preset findings by `preset.toLowerCase()`, except a finding whose `preset` is `""` groups by `tag.toLowerCase()`; rows keep first-appearance order; `paragraphs` is the number of findings in the group; the row's `finding` is the group's first finding.
- Row sentences, verbatim, when `paragraphs` is greater than 1 (unchanged when it is 1): `The script names [GROTHER] in 14 paragraphs, and [GROTHER] is not in the cast.` / `The script names [HARBOR] in 3 paragraphs, and [HARBOR] is in the cast but has no LOCKED voice.` / `The script names preset BOMMS in 2 paragraphs, and BOMMS is not in audio.fxPresets.` / `The script's over marks on [VALE] name no preset, in 2 paragraphs.`
- Suggestion line, verbatim: `The cast index has Dock Hand Pim: tag the full name, [DOCK HAND PIM].` (the bracket is `suggest.toUpperCase()`); a row with `suggest` renders no Add button; the editor link renders as for any speaker row.
- The confirm wording is unchanged, `The script still names ${what}. Approve anyway?` with `1 speaker or preset that is not ready` / `${n} speakers or presets that are not ready`, and `n` is the number of rows.
- Commit messages end with the two trailers `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9`.

## Review Focus

1. The same tag in two cases, `[PIM]` and `[pim]`, is one row with `paragraphs: 2`, and the confirm says "1 speaker or preset". (Task 2 projection test "groups a tag without regard to case".)
2. Two different tags whose findings interleave keep first-appearance order, and each row's `finding` is its first. (Task 2 projection test "keeps first-appearance order".)
3. Two bare `over` marks on different tags, `[VALE over]` and `[PIM over]`, are two rows, not one empty-preset row. (Task 2 projection test "groups an empty preset by its tag".)
4. A tag that is the trailing words of two entries' names, `[PIM]` against `Dock Hand Pim` and `Harbor Pim`, carries no `suggest` key. (Task 1 test "suggests nothing when two entries end with the tag".)
5. A row with `suggest` still shows the editor link and never an Add button, and clicking approve counts that row once. (Task 2 page test "names the entry a tag is part of, and offers no Add".)

## File structure

- `console/shared/types.ts` — `suggest?: string` on the speaker shape of `ScriptFinding`.
- `console/server/script-marks.ts` — `scriptFindings` sets `suggest` on `"no-entry"` findings.
- `console/src/projections.ts` — `standingFindings(findings)`.
- `console/src/pages/Gate.tsx` — `ScriptFindings` renders rows from `standingFindings`; `answer` counts rows; the suggestion line.
- Tests: `console/test/script-marks.test.ts`, `console/test/client/projections.test.ts`, `console/test/client/gate-page.test.tsx`.

---

### Task 1: `suggest` on a no-entry finding

**Files:**
- Modify: `console/shared/types.ts` (the `ScriptFinding` type, around line 546)
- Modify: `console/server/script-marks.ts` (`scriptFindings`, around line 188)
- Test: `console/test/script-marks.test.ts` (the `describe("scriptFindings")` block, around line 178)

**Interfaces:**
- Consumes: `slugName` from `@showrunner/engine` (already imported in `script-marks.ts`); the `CastIndex` shape (`index.cast[key].name`).
- Produces: `ScriptFinding` speaker shape `{ kind: "speaker"; why: "no-entry" | "no-voice"; tag: string; name: string; line: number; suggest?: string }`. Task 2 reads `suggest`.

- [ ] **Step 1: Write the failing tests** in the `describe("scriptFindings")` block, using a local index that extends the block's `index` with `"dock-hand-pim": { name: "Dock Hand Pim", kind: "human", speaks: true, voice: locked }`:

```ts
it("suggests the one entry whose name ends with the tag's words, on a no-entry finding only", () => {
  const withPim = { version: 1, cast: { ...index.cast, "dock-hand-pim": { name: "Dock Hand Pim", kind: "human", speaks: true, voice: locked } } };
  expect(scriptFindings('[PIM] "a"\n\n[HAND PIM] "b"\n\n[DOCK] "c"\n', withPim, [], presets)).toEqual([
    { kind: "speaker", why: "no-entry", tag: "PIM", name: "Pim", line: 1, suggest: "Dock Hand Pim" },
    { kind: "speaker", why: "no-entry", tag: "HAND PIM", name: "Hand Pim", line: 3, suggest: "Dock Hand Pim" },
    { kind: "speaker", why: "no-entry", tag: "DOCK", name: "Dock", line: 5 },
  ]);
  expect(scriptFindings('[DOCK] "c"\n', withPim, [], presets)[0]).not.toHaveProperty("suggest");
});
it("suggests nothing when two entries end with the tag", () => {
  const twoPims = { version: 1, cast: { ...index.cast,
    "dock-hand-pim": { name: "Dock Hand Pim", kind: "human", speaks: true, voice: locked },
    "harbor-pim": { name: "Harbor Pim", kind: "human", speaks: true, voice: locked } } };
  const [f] = scriptFindings('[PIM] "a"\n', twoPims, [], presets);
  expect(f).toEqual({ kind: "speaker", why: "no-entry", tag: "PIM", name: "Pim", line: 1 });
  expect(f).not.toHaveProperty("suggest");
});
it("a no-voice finding carries no suggest, even when another entry's name ends with the tag", () => {
  const withPims = { version: 1, cast: { ...indexWithVoiceless, "old-harbor": { name: "Old Harbor", kind: "place", speaks: false } } };
  const [f] = scriptFindings('[HARBOR] "a"\n', withPims, [], presets);
  expect(f).toEqual({ kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 });
  expect(f).not.toHaveProperty("suggest");
});
```

(`indexWithVoiceless` is the block's existing `{ version: 1, cast: { ...index.cast, ...VOICELESS } }`; `[HARBOR]` resolves to the `harbor` entry by key, so it is `no-voice`.)

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -w console -- script-marks`
Expected: the three new tests fail on `suggest` (first two) and pass trivially (third) — note which in the report.

- [ ] **Step 3: Add `suggest?: string` to the speaker shape** in `console/shared/types.ts`, with a doc line: on `"no-entry"` only, the name of the one index entry whose slugged name ends with the tag's slug (spec §5.7, 2026-12-28).

- [ ] **Step 4: Implement in `scriptFindings`**: for the `entry === undefined` branch, compute `const ending = "-" + tagSlug; const matches = Object.values(index.cast).filter((e) => slugName(e.name).endsWith(ending));` and push `{ …, ...(matches.length === 1 ? { suggest: matches[0]!.name } : {}) }`. `tagSlug` is already computed in the loop. Keep `tagToName` as the `name`.

- [ ] **Step 5: Typecheck and test**

Run: `npm run typecheck -w console && npm test -w console -- script-marks`
Expected: PASS, every test in the file.

- [ ] **Step 6: Commit**

```bash
git add console/shared/types.ts console/server/script-marks.ts console/test/script-marks.test.ts
git commit -m "console: a no-entry finding names the one cast entry whose name ends with the tag"
```
(with the two trailers)

---

### Task 2: One row per name on the Gate page

**Files:**
- Modify: `console/src/projections.ts` (add `standingFindings` beside `scriptMarkLegend`)
- Modify: `console/src/pages/Gate.tsx` (`ScriptFindings`, around line 240; `answer`, around line 312)
- Test: `console/test/client/projections.test.ts` (new `describe("standingFindings")` beside `describe("scriptMarkLegend")`, around line 797)
- Test: `console/test/client/gate-page.test.tsx` (the `describe("the script-gate check")` block, around line 597)

**Interfaces:**
- Consumes: `ScriptFinding` with `suggest?` from Task 1 (`console/shared/types.ts`).
- Produces: `export function standingFindings(findings: ScriptFinding[]): { finding: ScriptFinding; paragraphs: number }[]` in `console/src/projections.ts`.

- [ ] **Step 1: Write the failing projection tests**

```ts
describe("standingFindings", () => {
  const sp = (tag: string, line: number): ScriptFinding => ({ kind: "speaker", why: "no-entry", tag, name: tag, line });
  const pr = (tag: string, preset: string, line: number): ScriptFinding => ({ kind: "preset", preset, tag, line, presets: ["COMMS"] });
  it("groups a tag without regard to case and counts its paragraphs", () => {
    expect(standingFindings([sp("PIM", 1), sp("pim", 3)])).toEqual([{ finding: sp("PIM", 1), paragraphs: 2 }]);
  });
  it("keeps first-appearance order and each row's first finding", () => {
    expect(standingFindings([sp("PIM", 1), sp("JOHNNY", 3), sp("PIM", 5)])).toEqual([
      { finding: sp("PIM", 1), paragraphs: 2 }, { finding: sp("JOHNNY", 3), paragraphs: 1 },
    ]);
  });
  it("groups presets by preset without regard to case, and an empty preset by its tag", () => {
    expect(standingFindings([pr("VALE", "BOMMS", 1), pr("PIM", "bomms", 3), pr("VALE", "", 5), pr("PIM", "", 7)])).toEqual([
      { finding: pr("VALE", "BOMMS", 1), paragraphs: 2 }, { finding: pr("VALE", "", 5), paragraphs: 1 }, { finding: pr("PIM", "", 7), paragraphs: 1 },
    ]);
  });
  it("answers [] for []", () => { expect(standingFindings([])).toEqual([]); });
});
```

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w console -- projections`
Expected: FAIL, `standingFindings` is not exported.

- [ ] **Step 3: Implement `standingFindings`** in `console/src/projections.ts`: one pass over `findings` with a `Map<string, { finding; paragraphs }>` keyed `speaker:${tag.toLowerCase()}` / `preset:${preset.toLowerCase()}` / `preset-empty:${tag.toLowerCase()}`; answer `[...map.values()]`. Doc comment cites spec §5.7 "One row per name".

- [ ] **Step 4: Run the projection tests**

Run: `npm test -w console -- projections`
Expected: PASS.

- [ ] **Step 5: Write the failing page tests** in `describe("the script-gate check")`, in the file's style (`findings = […]`, `mount(gateView())`, `screen`):

```ts
it("shows one row per name with the paragraph count, and the confirm counts names", async () => {
  findings = [1, 3, 5].map((line) => ({ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line }));
  const { fetchMock } = mount(gateView());
  expect(await screen.findByText("The script names [JOHNNY] in 3 paragraphs, and [JOHNNY] is not in the cast.")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Add Johnny to this episode's cast" })).toHaveLength(1);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: /^approve/i }));
  expect(confirm).toHaveBeenCalledWith("The script still names 1 speaker or preset that is not ready. Approve anyway?");
  expect(postsTo(fetchMock, "/gate")).toEqual([]);
});
it("names the entry a tag is part of, and offers no Add", async () => {
  findings = [{ kind: "speaker", why: "no-entry", tag: "PIM", name: "Pim", line: 12, suggest: "Dock Hand Pim" }];
  mount(gateView());
  expect(await screen.findByText(/The script names \[PIM\], who is not in the cast/)).toBeInTheDocument();
  expect(screen.getByText("The cast index has Dock Hand Pim: tag the full name, [DOCK HAND PIM].")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  expect(screen.getByRole("link", { name: /open the editor/ })).toBeInTheDocument();
});
it("counts two paragraphs of one preset as one row, in the preset sentence", async () => {
  findings = [{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 2, presets: ["COMMS"] }, { kind: "preset", preset: "bomms", tag: "PIM", line: 9, presets: ["COMMS"] }];
  mount(gateView());
  expect(await screen.findByText("The script names preset BOMMS in 2 paragraphs, and BOMMS is not in audio.fxPresets.")).toBeInTheDocument();
});
```

Read the block's existing tests first for the approve button's accessible name and for the `vi.spyOn(window, "confirm")` restore convention (the file comment near line 40 says spies are restored by hand); follow both exactly.

- [ ] **Step 6: Run to see them fail**

Run: `npm test -w console -- gate-page`
Expected: FAIL on the grouped sentence, the single Add button, and the suggestion line.

- [ ] **Step 7: Implement in `Gate.tsx`**: `ScriptFindings` maps over `standingFindings(findings)`; each row's key is the group key or `${finding.kind}:${finding.tag}:${finding.preset ?? ""}`; the sentence picks the `paragraphs > 1` form from the Global Constraints verbatim, else the existing one; for a speaker row with `finding.suggest`, render the quiet suggestion line after the sentence and skip the Add button (the editor link stays). In `answer`, `standing` becomes `standingFindings(check.data?.findings ?? []).length` when `isScriptGate`.

- [ ] **Step 8: Typecheck, test, build**

Run: `npm run typecheck -w console && npm test -w console && npm run build -w console`
Expected: PASS, build clean.

- [ ] **Step 9: Commit**

```bash
git add console/src/projections.ts console/src/pages/Gate.tsx console/test/client/projections.test.ts console/test/client/gate-page.test.tsx
git commit -m "console: the script-gate check shows one row per name, counts names in the confirm, and names the entry a partial tag belongs to"
```
(with the two trailers)

---

## After the branch merges

Production rebuild and console restart only (`~/.showrunner/start-console.sh`); no show-side change. s02e05's script already tags `[ERNIE GROTHER …]` (DeadLight2 commit 1ef59c4), so its gate would show no finding either way.
