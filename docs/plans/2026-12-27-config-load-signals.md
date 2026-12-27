# Config load signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two changes Ryan approved on 2026-12-27 after PR #141 merged: a bad `audio.fxPresetNotes` value no longer refuses the whole show but is dropped with a warning the showrunner can see, and the editor legend and the script-gate check say so when `showrunner.json` did not load and they are answering from the config loaded at startup.

**Architecture:** The engine's `ShowConfig` gains `warnings: string[]`, the notes the loader took without refusing the file; today only `fxPresetNotes` writes to it. The console's two per-request routes (`script-marks`, `script-check`) gain `notices: string[]`: on a failed load, the fallback sentence plus the startup config's warnings; on a good load, that load's warnings. The Edit page and the Gate page render each notice as a quiet line. The console worker writes each warning to the run's worker log at start.

**Tech Stack:** TypeScript strict/ESM, vitest, React + react-router (client tests with testing-library), Hono.

**Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md`, §5.2 (the `fxPresetNotes` paragraph and `ShowConfig.warnings`), §5.6 ("The config is read from `showrunner.json` on every request", `notices`) and §5.7 ("Where it lives", `ScriptCheck.notices`), all amended 2026-12-27. Ruling R-13 in `docs/plans/2026-12-26-over-fx-mark-deferred.md` is what this plan resolves.

## Global Constraints

- No show's name in `engine/`, `scripts/`, `render/`, `tools/`, `console/`: this grep must print no hit that main does not already print (ruling R-02 of the deferred record; main prints 98 as of e1daccc) — `grep -rniwE 'dead ?light|deadlight|sarn|sable|opha|cricket|remo|trent|ilvaren|coalvane|the mute|ansa|mardo' engine/ scripts/ render/ tools/ console/ --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=show-data --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.pytest_cache --exclude-dir=public`. Fixtures use Harbor Lights (Vale, the Warden, Dock Hand Pim, Maeve, the Gull, Harbor).
- The two warning sentences, verbatim (spec §5.2): `showrunner.json: audio.fxPresetNotes.<NAME> was ignored: it must be a non-empty string (one sentence describing the preset)` for one bad note, and `showrunner.json: audio.fxPresetNotes was ignored: it must be an object of preset name → one-sentence description` for a table that is not an object. `fxPresets` is still refused by name exactly as today.
- `ShowConfig.warnings` is optional on the type, always present (`[]` at least) on a config `loadShowConfig` returns (spec §5.2).
- The fallback sentence, verbatim (spec §5.6): `showrunner.json did not load, so this is the table from startup: <message>`, where `<message>` is the thrown error's `message` (`String(err)` when it is not an `Error`). On a fallback, `notices` is that sentence followed by `ctx.show.warnings ?? []`; on a good load, `notices` is that load's `warnings ?? []`.
- `notices` is always an array on both `ScriptMarks` and `ScriptCheck`, `[]` on every early return of `scriptCheck` (spec §5.7). The routes still never answer a non-200 for a config problem, and an unreadable cast index still answers `speakers: []` / no findings (rulings R-05 and R-09, unchanged).
- The pages draw nothing for an empty `notices`; each sentence otherwise renders as a quiet line, under the legend's three rows on the Edit page and above the findings on the Gate page, with findings or without (spec §5.6, §5.7).
- Commit messages end with the two trailers `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9`.

## Review Focus

1. A config whose `fxPresetNotes` has one bad note and one good one: the good note survives, the bad one is dropped, and `warnings` has exactly one sentence naming the bad key. (Task 1 test "drops a bad audio.fxPresetNotes value with a warning and keeps the rest".)
2. A note for a preset that `fxPresets` does not name (a stray `DOCK` note): kept, no warning; the legend already ignores it. (Task 1 test, same block.)
3. The console started on a config with a bad note, then `showrunner.json` is overwritten with text that is not JSON: `notices` is the fallback sentence and then the startup warning, in that order. (Task 2 test "names a showrunner.json that did not load, and carries the startup config's warnings".)
4. The Gate page at the script gate with no findings but one notice: the quiet line renders, and the approve button is unaffected. (Task 2 test "shows a config notice above the findings, with findings or without".)
5. A run started on a config with a warning: the worker log carries the sentence. (Task 1, `console/test/worker.test.ts` if its harness runs `runOnce` against a show root written by the test; otherwise the implementer reports it as untested and the controller rules.)

## File structure

- `engine/src/show-config.ts` — `ShowConfig.warnings?: string[]`; `fxPresetNotes(audio, warnings)` drops instead of throwing; `loadShowConfig` materialises `warnings`; the `audio.fxPresetNotes` row's `readBy` text says a bad value is dropped with a warning.
- `console/worker/main.ts` — after the lock is taken, one `note(warning)` per `show.warnings` entry.
- `tools/templates/canon/pipeline-artifacts.md` — one sentence after the `audio.fxPresetNotes` bullet.
- `console/shared/types.ts` — `notices: string[]` on `ScriptMarks` and `ScriptCheck`.
- `console/server/script-marks.ts` — `currentShow(ctx)` returns `{ show, notices }`; `scriptMarks` and `scriptCheck` carry `notices`.
- `console/src/pages/Edit.tsx`, `console/src/pages/Gate.tsx` — render the notices.
- Tests: `engine/test/show-config.test.ts`, `console/test/worker.test.ts` (conditional), `console/test/script-marks.test.ts`, `console/test/client/edit-page.test.tsx`, `console/test/client/gate-page.test.tsx`.

---

### Task 1: The loader warns instead of refusing a bad preset note

**Files:**
- Modify: `engine/src/show-config.ts` (the `ShowConfig` interface at line 20; `fxPresetNotes` at line 190; the materialisation of `cfg.audio` below the `const audio = optRec(parsed, "audio")` line; the `audio.fxPresetNotes` row in `SHOW_CONFIG_KEYS`)
- Modify: `console/worker/main.ts:53-62` (`runOnce`, after `takeLock` succeeds)
- Modify: `tools/templates/canon/pipeline-artifacts.md:107-109`
- Test: `engine/test/show-config.test.ts:98-108`, `console/test/worker.test.ts`

**Interfaces:**
- Produces: `ShowConfig.warnings?: string[]` — present and an array on every config `loadShowConfig` returns. Task 2 reads it as `show.warnings ?? []`.

- [ ] **Step 1: Rewrite the failing test**

Replace the test at `engine/test/show-config.test.ts:98-108` ("materialises audio.fxPresetNotes as {} when absent, keeps a configured table, and refuses a bad one by name") with:

```ts
it("materialises audio.fxPresetNotes as {} when absent and keeps a configured table, with warnings: []", async () => {
  const absent = await loadShowConfig(await root(good));
  expect(absent.audio?.["fxPresetNotes"]).toEqual({});
  expect(absent.warnings).toEqual([]);
  const notes = { COMMS: "a radio link", HALL: "a big empty volume", DOCK: "a stray note for a preset fxPresets does not name" };
  const kept = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: notes } }));
  expect(kept.audio?.["fxPresetNotes"]).toEqual(notes);
  expect(kept.warnings).toEqual([]);
});
it("drops a bad audio.fxPresetNotes value with a warning and keeps the rest", async () => {
  for (const bad of [3, null, "", true, ["x"]]) {
    const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: { COMMS: bad, HALL: "a big empty volume" } } }));
    expect(cfg.audio?.["fxPresetNotes"], JSON.stringify(bad)).toEqual({ HALL: "a big empty volume" });
    expect(cfg.warnings, JSON.stringify(bad)).toEqual(["showrunner.json: audio.fxPresetNotes.COMMS was ignored: it must be a non-empty string (one sentence describing the preset)"]);
  }
  for (const table of ["COMMS", ["COMMS"], 7]) {
    const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: table } }));
    expect(cfg.audio?.["fxPresetNotes"], JSON.stringify(table)).toEqual({});
    expect(cfg.warnings, JSON.stringify(table)).toEqual(["showrunner.json: audio.fxPresetNotes was ignored: it must be an object of preset name → one-sentence description"]);
  }
  // fxPresets is still refused, and a refusal is not a warning.
  await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: { COMMS: 7 } } }))).rejects.toThrow(/audio\.fxPresets\.COMMS/);
});
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run engine/test/show-config.test.ts -t fxPresetNotes` from the repository root.
Expected: the first fails on `warnings` being `undefined`; the second fails with `ShowConfigError` thrown.

- [ ] **Step 3: Implement**

In `engine/src/show-config.ts`:
- `ShowConfig` gains `warnings?: string[]` with a doc comment saying what it is (spec §5.2: the notes the loader took without refusing the file; `[]` on every config the loader returns; optional because hand-built configs never pass through the loader).
- `fxPresetNotes(audio: Record<string, unknown> | undefined, warnings: string[]): Record<string, string>` — a non-object table pushes the table sentence and returns `{}`; a bad note pushes the note sentence and is skipped; the doc comment states the rule and why it differs from `fxPresets`.
- `loadShowConfig` declares `const warnings: string[] = []` before the `audio` materialisation, passes it in, and sets `warnings` on the returned config.
- The `audio.fxPresetNotes` row's `readBy` gains: "A value that is not a non-empty string is dropped with a warning in `ShowConfig.warnings`, never a refusal (spec §5.2, 2026-12-27)."

- [ ] **Step 4: Run the engine suite**

Run: `npm run typecheck -w engine && npm test -w engine`. Expected: all pass (388 passed, 5 skipped before this task, plus the new assertions).

- [ ] **Step 5: The worker log carries the warnings**

In `console/worker/main.ts` `runOnce`, right after the lock is taken and before the build: `for (const warning of show.warnings ?? []) await note(warning);`. Read `console/test/worker.test.ts`: if it runs `runOnce` against a show root the test writes, add one case that writes `audio: { fxPresetNotes: { COMMS: "" } }` into that root's `showrunner.json` and asserts the worker log contains the note sentence; if the harness does not run `runOnce` that way, do not build a harness — say so in the report.

- [ ] **Step 6: The canon sentence**

In `tools/templates/canon/pipeline-artifacts.md`, after the `audio.fxPresetNotes` bullet's last line ("name; the tts-script agent never reads it."), append to the same bullet: " A note that is not a plain sentence is dropped with a warning in the editor's legend and the worker log, never a refusal." Keep the file's wrap width.

- [ ] **Step 7: Run the console and tools suites**

Run: `npm run build -w engine && npm run typecheck -w console && npm test -w console && npm run build -w tools && npm run typecheck -w tools && npm test -w tools`. Expected: all pass.

- [ ] **Step 8: Commit**

One commit: `engine/src/show-config.ts`, `engine/test/show-config.test.ts`, `console/worker/main.ts`, `console/test/worker.test.ts` (if changed), `tools/templates/canon/pipeline-artifacts.md`. Summary line in the repository's style, for example `config: a bad audio.fxPresetNotes value is dropped with a warning, never refused (spec §5.2)`.

---

### Task 2: The legend and the script-gate check say when they answer from the startup config

**Files:**
- Modify: `console/shared/types.ts:527-544` (`ScriptMarks`, `ScriptCheck`)
- Modify: `console/server/script-marks.ts` (`currentShow` at line 42; `scriptMarks` at line 50; `scriptCheck`)
- Modify: `console/src/pages/Edit.tsx:203-210` (inside the `<details className="marks-legend">`)
- Modify: `console/src/pages/Gate.tsx:508` (just above the `ScriptFindings` block)
- Test: `console/test/script-marks.test.ts` (beside the test at line 131), `console/test/client/edit-page.test.tsx` (the `MARKS` fixture at line 80), `console/test/client/gate-page.test.tsx` (the `findings` mutable at line 169 and `stubFetch`)

**Interfaces:**
- Consumes: `ShowConfig.warnings?: string[]` from Task 1.
- Produces: `ScriptMarks.notices: string[]`, `ScriptCheck.notices: string[]`.

- [ ] **Step 1: Server tests**

In `console/test/script-marks.test.ts`, beside "falls back to the config loaded at startup while showrunner.json does not load":

```ts
it("answers notices: [] when showrunner.json loads cleanly", async () => {
  const { app } = await marksShowWithRoot({ cast: CAST, audio: AUDIO });
  expect((await marks(app)).notices).toEqual([]);
});
it("names a showrunner.json that did not load, and carries the startup config's warnings", async () => {
  const { app, root } = await marksShowWithRoot({ cast: CAST, audio: { ...AUDIO, fxPresetNotes: { COMMS: "" } } });
  const warning = "showrunner.json: audio.fxPresetNotes.COMMS was ignored: it must be a non-empty string (one sentence describing the preset)";
  expect((await marks(app)).notices).toEqual([warning]);
  expect((await marks(app)).presets.find((p) => p.name === "COMMS")).not.toHaveProperty("about");
  await writeIn(root, "showrunner.json", "not json");
  const fallen = (await marks(app)).notices;
  expect(fallen).toHaveLength(2);
  expect(fallen[0]).toMatch(/^showrunner\.json did not load, so this is the table from startup: showrunner\.json at .* is not valid JSON/);
  expect(fallen[1]).toBe(warning);
  await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: { ...AUDIO, fxPresets: { COMMS: 7 } } }));
  expect((await marks(app)).notices[0]).toMatch(/^showrunner\.json did not load, so this is the table from startup: .*audio\.fxPresets\.COMMS/);
});
```

And in the script-check tests: the check answers `notices: []` when the file loads; after the script-gate fixture's `showrunner.json` is overwritten with `"not json"`, `(await check(app)).notices[0]` matches `/^showrunner\.json did not load, so this is the table from startup: /`; and when the open gate is not `script-gate` the answer is `{ findings: [], notices: [] }`. Read the existing `atScriptGate` helper and reuse it; if the check's fixture has no helper to rewrite `showrunner.json`, write one modelled on `writeIn`.

- [ ] **Step 2: Run the server tests to see them fail**

Run: `npx vitest run console/test/script-marks.test.ts` from the repository root (after `npm run build -w engine`). Expected: the new tests fail on `notices` being `undefined`.

- [ ] **Step 3: Implement the server side**

- `console/shared/types.ts`: `ScriptMarks` and `ScriptCheck` gain `notices: string[]`, each with a doc comment quoting spec §5.6's rule (the fallback sentence then the startup warnings; a clean load's warnings; `[]` when there is nothing to say).
- `console/server/script-marks.ts`: `currentShow(ctx): Promise<{ show: ShowConfig; notices: string[] }>` — on success `{ show, notices: show.warnings ?? [] }`; on a throw `{ show: ctx.show, notices: [\`showrunner.json did not load, so this is the table from startup: ${message}\`, ...(ctx.show.warnings ?? [])] }` with `message` = `err instanceof Error ? err.message : String(err)`. `scriptMarks` and `scriptCheck` use it and return `notices`; every early return of `scriptCheck` returns `{ findings: [], notices: [] }`.

- [ ] **Step 4: Run the server tests**

Run: `npx vitest run console/test/script-marks.test.ts`. Expected: pass.

- [ ] **Step 5: Page tests**

`console/test/client/edit-page.test.tsx`: add `notices: []` to `MARKS`. Add a test "shows a config notice under the legend" that mounts the editor on the script path with `onMarks` answering `{ ...MARKS, notices: ["showrunner.json did not load, so this is the table from startup: showrunner.json at /tmp/x/showrunner.json is not valid JSON: Unexpected token"] }` and asserts `screen.getByText(/did not load, so this is the table from startup/)` is in the document; and in the existing legend test assert `screen.queryByText(/did not load/)` is null.

`console/test/client/gate-page.test.tsx`: beside `let findings`, add `let notices: string[] = []`, reset it in `beforeEach`, and answer `{ findings, notices }` from the check stub. Add "shows a config notice above the findings, with findings or without": `findings = []`, `notices = ["showrunner.json did not load, so this is the table from startup: showrunner.json at /tmp/x/showrunner.json is not valid JSON: Unexpected token"]`, mount at the script gate, assert the sentence renders and the approve button is still enabled.

- [ ] **Step 6: Implement the pages**

- `Edit.tsx`: inside the `<details className="marks-legend">`, after the three `.marks-row` divs, one `<p className="quiet" key={n}>{n}</p>` per `marks.data.notices` entry (nothing for `[]`). Update the comment above the block, which says a failed fetch "says nothing": a failed fetch still draws nothing; a successful fetch with notices says them.
- `Gate.tsx`: just above the `isScriptGate && check.data !== null && check.data.findings.length > 0` block, render `isScriptGate && check.data !== null && check.data.notices.map((n) => <p key={n} className="quiet">{n}</p>)`.

- [ ] **Step 7: Run the console suite**

Run: `npm run typecheck -w console && npm test -w console`. Expected: all pass.

- [ ] **Step 8: Commit**

One commit: the four source files and the three test files. Summary line for example `console: the legend and the script-gate check say when showrunner.json did not load (spec §5.6, §5.7)`.

---

## After the branch merges

- Rebuild the production worktree and restart the console on 4410, the standing recipe.
- No show-side change: Dead Light's seven notes are already good sentences, so `warnings` is `[]` for it.
