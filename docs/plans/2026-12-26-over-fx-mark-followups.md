# The `over` mark, follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three requests Ryan made on 2026-12-26 after PR #140 merged ("yes flag it, and re-read the table on each request"): a script tag that resolves to a cast entry with no usable voice becomes a script-gate finding with its own sentence and its own Add button, and the editor legend and the script-gate check read `showrunner.json` on every request so a new preset needs no console restart; and (added later the same day) every item of the editor legend carries a hover text, the Speakers row shows three example tags instead of the roster, and a sibling table `audio.fxPresetNotes` supplies the preset descriptions.

**Architecture:** Both changes live in `console/server/script-marks.ts` and its tests, with one type widened in `console/shared/types.ts` and the Gate page's findings block reading the new `why` field. The script-gate check's "known speaker" test becomes the legend's own eligibility rule (speaks, voice LOCKED); the outline silences a finding only with a line tagged `speaks`, and "Add" writes `, speaks` into an existing line rather than a second line. The two routes call the engine's `loadShowConfig` per request and fall back to the startup config when the file does not load.

**Tech Stack:** TypeScript strict/ESM, vitest, React + react-router (client tests with testing-library), Hono.

**Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md`, §5.6 ("The config is read from `showrunner.json` on every request") and §5.7 (the speaker finding, widened; the Add button), both amended 2026-12-26 (later). Rulings R-08 and R-09 in `docs/plans/2026-12-26-over-fx-mark-deferred.md`.

## Global Constraints

- No show's name in `engine/`, `scripts/`, `render/`, `tools/`, `console/`: this grep must print no hit that main does not already print (ruling R-02 of the deferred record; main prints 100) — `grep -rniwE 'dead ?light|deadlight|sarn|sable|opha|cricket|remo|trent|ilvaren|coalvane|the mute|ansa|mardo' engine/ scripts/ render/ tools/ console/ --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=show-data --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.pytest_cache --exclude-dir=public`. Fixtures use Harbor Lights (Vale, the Warden, Dock Hand Pim, Maeve, the Gull, Harbor).
- A speaker is **ready** when the cast index resolves the tag (`castKey`) to an entry with `speaks === true` and `voiceReady(entry)` (spec §5.7, the same rule as the legend's eligibility in §5.6). A tag that is not a ready speaker is a speaker finding, `why: "no-entry"` when the index resolves nothing and `why: "no-voice"` otherwise.
- Only an outline `## Cast` line **tagged `speaks`** silences a speaker finding (spec §5.7), matched by `slugName` equality against the tag and, for `"no-voice"`, against the entry's display name as well.
- The `"no-voice"` finding's `name` is the index entry's display name (`The Warden`), the `"no-entry"` finding's `name` is the tag in title case (`Johnny`).
- The sentences and the button, verbatim (spec §5.7): `The script names [TAG], who is not in the cast.` with button `Add <Name> to this episode's cast` for `"no-entry"`; `The script names [TAG], who is in the cast but has no LOCKED voice.` with quiet line `The casting stop will ask for the voice.` and button `Add <Name> as a speaker in this episode's cast` for `"no-voice"`.
- An unreadable, absent or malformed cast index still answers **no findings at all** (ruling R-05), unchanged.
- The legend route and the script-gate check read the show config through the engine's `loadShowConfig(ctx.showRoot)` on each request and fall back to `ctx.show` when it throws (spec §5.6). Nothing else in the console changes how it reads the config.
- Commit messages end with the two trailers `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9`.

## Review Focus

1. `[NARRATOR]` typed in a script: the narrator entry speaks and is LOCKED, so it is not a finding even though the legend never lists it. (Task 1 test "a tag naming the narrator is a ready speaker".)
2. The outline lists the voiceless entry under its article-less name — `- Warden (recurring, speaks)` for the entry "The Warden": silenced, by `slugName` equality. (Task 1 test "is silent about a tag the outline lists tagged speaks".)
3. The outline already lists the name but without `speaks` — `- Harbor (location)`: still a finding, and Add turns that line into `- Harbor (location, speaks)` rather than adding a second line. (Task 1 tests on `withCastLine` and the route.)
4. `showrunner.json` mid-edit (not JSON) or refused by the loader (a preset chain that is a number) while the page refetches: the legend and the check answer from the startup config, never a non-200. (Task 2 test "falls back to the config loaded at startup".)
5. A tag that resolves to a `speaks: true` entry whose voice is `null` (silent by design): `"no-voice"`, because the tts-script agent would refuse it. (Task 1 test "flags a tag that resolves to an entry that does not speak, or has no LOCKED voice".)
6. An older `showrunner.json` with presets but no `fxPresetNotes`, or a note for a preset the table does not define: the legend hovers the chain alone and ignores the stray note; nothing fails. (Task 4 test "hovers a preset with its note and chain, or the chain alone"; Task 3's loader default.)
7. A show whose cast index yields fewer than three speakers, or none: the Speakers row shows what there is, the examples fall back to `NAME` with "the speaker" in the hover. (Task 4 tests.)

---

## File structure

- `console/shared/types.ts` — `ScriptFinding`'s speaker variant gains `why`.
- `console/server/script-marks.ts` — `scriptFindings` (widened test, `OutlineCastEntry[]`), `withCastLine` (writes `speaks` into an existing line), `currentShow` (per-request config), `scriptMarks` and `scriptCheck` use it.
- `console/src/pages/Gate.tsx` — the `ScriptFindings` component reads `why`.
- `console/test/script-marks.test.ts`, `console/test/client/gate-page.test.tsx` — extended.
- `engine/src/show-config.ts`, `tools/src/init/config.ts`, `tools/templates/canon/pipeline-artifacts.md` — the `audio.fxPresetNotes` table (Task 3).
- `console/src/projections.ts`, `console/src/pages/Edit.tsx` — the legend's hovers and the three-tag Speakers row (Task 4).

---

### Task 1: The "no-voice" speaker finding

**Files:**
- Modify: `console/shared/types.ts:533-539` (`ScriptFinding`)
- Modify: `console/server/script-marks.ts` (`scriptFindings`, `withCastLine`, `scriptCheck`)
- Modify: `console/src/pages/Gate.tsx:139-180` (`ScriptFindings`)
- Test: `console/test/script-marks.test.ts`, `console/test/client/gate-page.test.tsx`

**Interfaces:**
- Consumes: `castKey`, `voiceReady`, `slugName`, `parseCastSection` and the type `OutlineCastEntry` (`{ name: string; tags: string[] }`, `engine/src/needs.ts:18`) from `@showrunner/engine` — export the type from `engine/src/index.ts` if it is not already exported, and rebuild the engine (`npm run build -w engine`) before the console typecheck.
- Produces, in `console/shared/types.ts`:

```ts
/** One thing the script names that the show does not know (spec 2026-12-26 §5.7). `line` is the
 *  1-based line of the paragraph that carries the mark. A speaker finding is a tag that is not a
 *  ready speaker — `why: "no-entry"` when the cast index resolves nothing (`name` is the tag in
 *  title case), `why: "no-voice"` when it resolves an entry that does not speak or has no LOCKED
 *  voice (`name` is the entry's display name) — and that no outline `## Cast` line tagged
 *  `speaks` declares; a preset finding names no key of `audio.fxPresets`. */
export type ScriptFinding =
  | { kind: "speaker"; why: "no-entry" | "no-voice"; tag: string; name: string; line: number }
  | { kind: "preset"; preset: string; tag: string; line: number; presets: string[] };
```

and in `console/server/script-marks.ts`:

```ts
export function scriptFindings(script: string, index: CastIndex | undefined, outlineCast: OutlineCastEntry[], presets: Record<string, string>): ScriptFinding[];
/** Declares `name` a speaker in the outline's `## Cast`: appends `- <name> (guest, speaks)` (creating the
 *  section at the end when absent); when a line already names it (by slugName) without `speaks`, writes
 *  `, speaks` inside that line's parentheses; a line that already carries `speaks` is left alone. */
export function withCastLine(outline: string, name: string): string;
```

- [ ] **Step 1: Write the failing pure tests** in `console/test/script-marks.test.ts`. The existing `scriptFindings` fixture's two entries have no `voice`, so under the widened rule they would be `"no-voice"` findings: give `vale` and `the-warden` in that fixture `voice: { status: "LOCKED" }`, and add a `narrator` entry (`{ name: "Narrator", kind: "voice", speaks: true, voice: { status: "LOCKED" } }`). Replace the test "is silent about a tag the outline already lists" and add the following; the existing expectations that build a speaker finding gain `why: "no-entry"`.

```ts
const VOICELESS = {
  harbor: { name: "Harbor", kind: "place", speaks: false },
  maeve: { name: "Maeve", kind: "human", speaks: true, voice: { ref: "r", status: "candidate" } },
  gull: { name: "The Gull", kind: "animal", speaks: true, silent: true, voice: null },
};
const indexWithVoiceless = { version: 1, cast: { ...index.cast, ...VOICELESS } };
it("flags a tag that resolves to an entry that does not speak, or has no LOCKED voice, with the entry's own name", () => {
  expect(scriptFindings('[HARBOR] "a"\n\n[maeve] "b"\n\n[GULL] "c"\n', indexWithVoiceless, [], presets)).toEqual([
    { kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 },
    { kind: "speaker", why: "no-voice", tag: "maeve", name: "Maeve", line: 3 },
    { kind: "speaker", why: "no-voice", tag: "GULL", name: "The Gull", line: 5 },
  ]);
});
it("a tag naming the narrator is a ready speaker", () => {
  expect(scriptFindings('[NARRATOR] "a"\n', index, [], presets)).toEqual([]);
});
it("is silent about a tag the outline lists tagged speaks, under the entry's name or the tag's", () => {
  expect(scriptFindings('[JOHNNY] "Hey."\n', index, [{ name: "Johnny", tags: ["guest", "speaks"] }], presets)).toEqual([]);
  expect(scriptFindings('[HARBOR] "a"\n', indexWithVoiceless, [{ name: "Harbor", tags: ["location", "speaks"] }], presets)).toEqual([]);
  expect(scriptFindings('[GULL] "c"\n', indexWithVoiceless, [{ name: "The Gull", tags: ["recurring", "speaks"] }], presets)).toEqual([]);
  expect(scriptFindings('[THE GULL] "c"\n', indexWithVoiceless, [{ name: "Gull", tags: ["recurring", "speaks"] }], presets)).toEqual([]);
});
it("is not silenced by an outline line without speaks, for either reason", () => {
  expect(scriptFindings('[JOHNNY] "Hey."\n', index, [{ name: "Johnny", tags: ["guest"] }], presets))
    .toEqual([{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 1 }]);
  expect(scriptFindings('[HARBOR] "a"\n', indexWithVoiceless, [{ name: "Harbor", tags: ["location"] }], presets))
    .toEqual([{ kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 }]);
});
```

and in `describe("withCastLine")`:

```ts
it("writes speaks into an existing line that lacks it, and leaves a line that has it alone", () => {
  const outline = "# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location)\n\n## Beats\n- one\n";
  expect(withCastLine(outline, "Harbor")).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location, speaks)\n\n## Beats\n- one\n");
  expect(withCastLine(outline, "Vale")).toBe(outline);
  expect(withCastLine(outline, "HARBOR")).toBe(withCastLine(outline, "Harbor"));
});
```

- [ ] **Step 2: Write the failing route test** in `describe("GET /script-check and POST /cast-line")`. The `CAST` fixture at the top of the file already carries `harbor` (a place), `maeve` (candidate voice) and `gull` (null voice); the existing expectation in "lists the script's unknown speakers and presets at the script gate" gains `why: "no-entry"`.

```ts
it("flags a tag that resolves to a voiceless entry, and Add writes speaks into its existing outline line", async () => {
  const { root, app } = await atScriptGate('[HARBOR] "The tide is in."\n\n[WARDEN] "Late."\n', { outline: "# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location)\n" });
  expect(await findings(app)).toEqual([{ kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 }]);
  expect((await postName(app, { name: "Harbor" })).status).toBe(200);
  expect(await readFile(path.join(root, OUTLINE), "utf8")).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location, speaks)\n");
  expect(await findings(app)).toEqual([]);
});
```

- [ ] **Step 3: Write the failing page test** in `console/test/client/gate-page.test.tsx`, beside "asks about an unknown speaker at the script gate" (read that test and `postsTo` first; every existing speaker-finding fixture in the file gains `why: "no-entry"`):

```ts
it("asks about a cast entry with no LOCKED voice in its own words, and 'Add … as a speaker' posts the entry's name", async () => {
  findings = [{ kind: "speaker", why: "no-voice", tag: "WARDEN", name: "The Warden", line: 4 }];
  const { fetchMock } = mount(gateView());
  expect(await screen.findByText(/The script names \[WARDEN\], who is in the cast but has no LOCKED voice\./)).toBeInTheDocument();
  expect(screen.getByText("The casting stop will ask for the voice.")).toBeInTheDocument();
  findings = [];
  fireEvent.click(screen.getByRole("button", { name: "Add The Warden as a speaker in this episode's cast" }));
  await waitFor(() => expect(postsTo(fetchMock, "/cast-line")).toEqual([{ name: "The Warden" }]));
  await waitFor(() => expect(screen.queryByText(/has no LOCKED voice/)).toBeNull());
});
```

- [ ] **Step 4: Run the three files and see them fail**

Run: `npm run typecheck -w console; npx vitest run console/test/script-marks.test.ts console/test/client/gate-page.test.tsx -w console` (or the equivalent `npm test -w console -- script-marks gate-page`; read `console/package.json` for the runner).
Expected: typecheck fails on `why`; the new tests fail.

- [ ] **Step 5: Implement.** In `types.ts`, the variant above. In `script-marks.ts`: `scriptFindings` builds `speaking` = the slugs of outline entries whose `tags` include `speaks`; per mark, `key = castKey(index, tag)`, `entry = key === undefined ? undefined : index.cast[key]`; a mark is declared when `speaking.has(slugName(tag))` or `entry !== undefined && speaking.has(slugName(entry.name))`; otherwise `entry === undefined` is `"no-entry"` with `tagToName(tag)`, and `!(entry.speaks === true && voiceReady(entry))` is `"no-voice"` with `entry.name`. `scriptCheck` passes `parseCastSection(outline).entries` (not the names). `withCastLine`: find the section's line whose parsed name has the slug; if its tags include `speaks` return the outline unchanged; if it exists, replace the last `)` on that line with `, speaks)`; else append as today. In `Gate.tsx`, branch the sentence, the quiet line and the button text on `f.why`. Update the module doc comments that still describe the old rule.

- [ ] **Step 6: Run the console typecheck and the whole console suite**

Run: `npm run build -w engine && npm run typecheck -w console && npm test -w console`
Expected: all green (539 passed on the baseline, plus the new tests).

- [ ] **Step 7: Commit**

```bash
git add engine/src/index.ts console/shared/types.ts console/server/script-marks.ts console/src/pages/Gate.tsx console/test/script-marks.test.ts console/test/client/gate-page.test.tsx
git commit -m "console: a tag naming a cast entry with no LOCKED voice is a script-gate finding (ruling R-08)"
```

(`engine/src/index.ts` only if the export was added.)

---

### Task 2: The config is read on every request

**Files:**
- Modify: `console/server/script-marks.ts` (`scriptMarks`, `speakers`, `scriptCheck`; one new private helper)
- Test: `console/test/script-marks.test.ts`

**Interfaces:**
- Consumes: `loadShowConfig(showRoot: string): Promise<ShowConfig>` and the type `ShowConfig` from `@showrunner/engine` (both already imported by `console/server/show.ts`).
- Produces (private to the module):

```ts
/** The show config as `showrunner.json` reads at this request (spec §5.6): the console loads it once
 *  at startup for everything else, but a preset added to `audio.fxPresets` must reach the legend and
 *  the check without a restart. A file that does not load — mid-edit, not JSON, refused by the
 *  loader — falls back to the startup config, never to an error. */
async function currentShow(ctx: ShowContext): Promise<ShowConfig>;
```

- [ ] **Step 1: Write the failing tests** in `console/test/script-marks.test.ts`, a new `describe("the config is read on every request")`. `marksShow` builds the app but does not return the root; return `{ app, root }` from it and adjust its callers, or add a sibling helper that does — implementer's choice. `CONFIG` below is the object `marksShow` writes, with `audio: AUDIO`.

```ts
it("GET /script-marks lists a preset added to showrunner.json after the console started", async () => {
  const { app, root } = await marksShowWithRoot({ cast: CAST, audio: AUDIO });
  expect((await marks(app)).presets.map((p) => p.name)).toEqual(["COMMS", "HALL"]);
  await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: { ...AUDIO, fxPresets: { ...AUDIO.fxPresets, SUIT: "highpass=f=500" } } }));
  expect((await marks(app)).presets.map((p) => p.name)).toEqual(["COMMS", "HALL", "SUIT"]);
});
it("falls back to the config loaded at startup while showrunner.json does not load", async () => {
  const { app, root } = await marksShowWithRoot({ cast: CAST, audio: AUDIO });
  await writeIn(root, "showrunner.json", "not json");
  expect((await marks(app)).presets.map((p) => p.name)).toEqual(["COMMS", "HALL"]);
  await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: { ...AUDIO, fxPresets: { COMMS: 7 } } }));
  expect((await marks(app)).presets.map((p) => p.name)).toEqual(["COMMS", "HALL"]);
});
it("GET /script-check knows a preset added to showrunner.json after the console started", async () => {
  const { root, app } = await atScriptGate('[VALE over SUIT] "x"\n');
  expect((await findings(app)).map((f) => f.kind)).toEqual(["preset"]);
  await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: { ...AUDIO, fxPresets: { ...AUDIO.fxPresets, SUIT: "highpass=f=500" } } }));
  expect(await findings(app)).toEqual([]);
});
```

(`atScriptGate` is in the later `describe`; place the third test there, or lift the helpers — the file's structure is the implementer's call. The first two tests must sit where `marks` is in scope.)

- [ ] **Step 2: Run and see them fail**

Run: the console runner on `console/test/script-marks.test.ts`.
Expected: the first and third fail (the table is the startup table); the second passes already and stays as the pin.

- [ ] **Step 3: Implement.** Add `currentShow` as specified. `scriptMarks`: `const show = await currentShow(ctx); const audio = show.audio ?? {};` and pass `show` down so `speakers` calls `loadCastIndex(ctx.showRoot, show)`. `scriptCheck`: the same `show` for `loadCastIndex` and for the preset table. The module doc comment names the rule and the fallback.

- [ ] **Step 4: Run the console typecheck and the whole console suite**

Run: `npm run typecheck -w console && npm test -w console`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add console/server/script-marks.ts console/test/script-marks.test.ts
git commit -m "console: the legend and the script-gate check read showrunner.json on every request (ruling R-09)"
```

---

### Task 3: The `audio.fxPresetNotes` table — loader, row, template show

**Files:**
- Modify: `engine/src/show-config.ts` (the row table near line 113; the `fxPresets` function near line 172; the materialisation near line 274)
- Modify: `tools/src/init/config.ts` (after `fxPresets`, near line 116)
- Modify: `tools/templates/canon/pipeline-artifacts.md` (the "Channel and room presets" subsection)
- Modify: `tools/test/fixtures/harbor-check-context.json` (if a test compares the materialised audio block: add `"fxPresetNotes": {}` beside `"fxPresets": {}`)
- Test: `engine/test/show-config.test.ts`, `tools/test/config.test.ts`, `tools/test/templates.test.ts`

**Interfaces:**
- Consumes: `isRecord`, `ShowConfigError`, `SHOW_CONFIG_FILE` in `show-config.ts`.
- Produces: `cfg.audio.fxPresetNotes: Record<string, string>` on every loaded config (default `{}`), validated the way `fxPresets` is; a row `{ path: "audio.fxPresetNotes", requiredBy: "none", default: {}, readBy: "console/server/script-marks.ts (the editor's marks legend: the hover on each preset name — spec 2026-12-26 §5.2). One plain sentence per preset name; the tts-script prompt never reads it" }`; the template config's `audio.fxPresetNotes` with these seven, in `fxPresets`' order and under its exact keys:

```ts
fxPresetNotes: {
  COMMS: "a radio link, ship to ship or ship to dock",
  SUIT: "a helmet radio, tight and compressed like a voice-activated mic",
  PA: "the ship's own speakers",
  BULKHEAD: "heard through a hatch or a wall, muffled",
  HALL: "a big empty volume, a hold or a hall",
  LOG: "a played-back recording, slightly degraded",
  BREAKING: "a failing link, chopped and dropping out",
},
```

- [ ] **Step 1: Write the failing loader tests** in `engine/test/show-config.test.ts`, beside the `fxPresets` test:

```ts
it("materialises audio.fxPresetNotes as {} when absent, keeps a configured table, and refuses a bad one by name", async () => {
  expect((await loadShowConfig(await root(good))).audio?.["fxPresetNotes"]).toEqual({});
  const notes = { COMMS: "a radio link", HALL: "a big empty volume" };
  expect((await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: notes } }))).audio?.["fxPresetNotes"]).toEqual(notes);
  for (const bad of [3, null, "", true, ["x"]]) {
    const dir = await root({ ...good, audio: { fxPresetNotes: { COMMS: bad } } });
    await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(ShowConfigError);
    await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(/audio\.fxPresetNotes\.COMMS/);
  }
  await expect(loadShowConfig(await root({ ...good, audio: { fxPresetNotes: "COMMS" } }))).rejects.toThrow(/audio\.fxPresetNotes/);
});
it("carries an audio.fxPresetNotes row defaulted to {}", () => {
  expect(SHOW_CONFIG_KEYS.find((k) => k.path === "audio.fxPresetNotes")?.default).toEqual({});
});
```

- [ ] **Step 2: Write the failing template tests** in `tools/test/config.test.ts`, beside "ships the seven house fx presets":

```ts
it("ships one note per house preset under audio.fxPresetNotes, under the presets' own keys in their order", () => {
  const notes = at(config, "audio.fxPresetNotes") as Record<string, string>;
  expect(Object.keys(notes)).toEqual(Object.keys(at(config, "audio.fxPresets") as Record<string, string>));
  expect(notes["COMMS"]).toBe("a radio link, ship to ship or ship to dock");
  expect(notes["BREAKING"]).toBe("a failing link, chopped and dropping out");
});
```

and in `tools/test/templates.test.ts`, beside the assertion at line 412 that the canon subsection names `audio.fxPresets`: `expect(text).toContain("`audio.fxPresetNotes`");`.

- [ ] **Step 3: Run and see them fail**

Run: `npm test -w engine -- show-config` and `npm test -w tools` (read each `package.json` for the runner's filter syntax).
Expected: the new tests fail; nothing else changes.

- [ ] **Step 4: Implement.** In `show-config.ts`: the row; a function `fxPresetNotes(audio)` mirroring `fxPresets` (absent → `{}`; not an object → refused by `audio.fxPresetNotes`; a value that is not a non-empty string → refused by `audio.fxPresetNotes.<NAME>`); `cfg.audio = { ...(audio ?? {}), fxPresets: fxPresets(audio), fxPresetNotes: fxPresetNotes(audio) }`; the comment above the `audio` read ("One key inside it, `fxPresets`, is validated") names both keys. Do not share one function between the two tables by passing the error text in — two small functions read better than one parameterised one; if you disagree, say so in the report. In `tools/src/init/config.ts`: the seven notes with a two-line comment that the legend's preset hover reads them. In the template canon subsection: one sentence after the preset table, "The sibling table `audio.fxPresetNotes` holds one plain sentence per preset, which the script editor's legend shows when the mouse rests on the preset's name; the tts-script agent never reads it." If a tools test compares the whole materialised audio block against `tools/test/fixtures/harbor-check-context.json`, add `"fxPresetNotes": {}` there.

- [ ] **Step 5: Run the engine and tools suites**

Run: `npm run typecheck -w engine && npm test -w engine && npm run build -w engine && npm run typecheck -w tools && npm test -w tools`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add engine/src/show-config.ts engine/test/show-config.test.ts tools/src/init/config.ts tools/test/config.test.ts tools/templates/canon/pipeline-artifacts.md tools/test/templates.test.ts tools/test/fixtures/harbor-check-context.json
git commit -m "config: audio.fxPresetNotes — one sentence per preset for the editor legend's hover (spec §5.2)"
```

(the fixture only if it changed.)

---

### Task 4: Hover texts on every legend item, and three speaker examples

**Files:**
- Modify: `console/shared/types.ts` (`ScriptMarks.presets`)
- Modify: `console/server/script-marks.ts` (`presets(audio)`)
- Modify: `console/src/projections.ts` (`ScriptMarkLegend`, `scriptMarkLegend`, near lines 940–985)
- Modify: `console/src/pages/Edit.tsx:204-206` (the three rows)
- Test: `console/test/script-marks.test.ts`, `console/test/client/projections.test.ts` (the `scriptMarkLegend` describe near line 797), `console/test/client/edit-page.test.tsx` (the legend describe near line 266)

**Interfaces:**
- Consumes: `cfg.audio.fxPresetNotes` from Task 3 (the console reads the audio bag loosely, so it must tolerate the key being absent on an older config).
- Produces, in `console/shared/types.ts`: `presets: { name: string; chain: string; about?: string }[]` (`about` present only when the show has a note for that preset — never an empty string, never `undefined` as a present key, so `toEqual` on the route stays exact).

In `console/src/projections.ts`:

```ts
export interface ScriptMarkLegend {
  /** The example marks with their hovers, in order: a plain tag, an `over` tag (absent when there are no presets), `[BEAT]`, `[PAUSE 2.0]`. */
  examples: { text: string; title: string }[];
  /** `untagged = narrator` and its hover. */
  narrator: { text: string; title: string };
  /** At most three speaker tags, bracketed, main cast first, each hovering the entry's display name. */
  speakers: { text: string; title: string }[];
  /** The quiet words after the speaker examples. */
  speakersNote: string;
  /** One per preset: the name, and the hover — the note, a line break, the chain; or the chain alone. */
  presets: { label: string; title: string }[];
  pauseLine: string;
  noPresetsLine: string;
}
export const BEAT_SECONDS = 0.8;
export function scriptMarkLegend(marks: ScriptMarks): ScriptMarkLegend;
```

The hover texts, verbatim (spec §5.6), with `name` the example speaker's display name or `the speaker` when the tag is the `NAME` placeholder, `lo`/`hi` the pause range, `preset` the first preset's name:
- plain tag: `the quoted words in ${name}'s voice; unquoted words stay the narrator's`
- over tag: `${name}'s voice through the ${preset} preset, quoted words only; nothing carries to the next paragraph`
- `[BEAT]`: `a ${BEAT_SECONDS} s pause; the segment splits here`
- `[PAUSE 2.0]`: `a pause of exactly n seconds, ${lo} to ${hi}; the segment splits here`
- narrator: `a paragraph with no tag is read in the narrator's voice`
- speakersNote: `any voiced cast name, in caps`

- [ ] **Step 1: Write the failing route test** in `console/test/script-marks.test.ts` (`describe("GET /script-marks")`): add `fxPresetNotes: { COMMS: "a radio link, ship to ship or ship to dock" }` to the `AUDIO` fixture and assert, in the first test or a new one, `presets` equals `[{ name: "COMMS", chain: "highpass=f=400,lowpass=f=3000", about: "a radio link, ship to ship or ship to dock" }, { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" }]` — HALL has no `about` key at all.

- [ ] **Step 2: Write the failing projection tests** in `console/test/client/projections.test.ts`, replacing the `scriptMarkLegend` describe's expectations as follows (the `marks` fixture gains `about: "a radio link, ship to ship or ship to dock"` on COMMS; add a fourth speaker `{ tag: "MAEVE", name: "Maeve", main: false }`):

```ts
it("composes the examples with their hovers from the main cast and the first preset", () => {
  expect(scriptMarkLegend(marks).examples).toEqual([
    { text: '[WARDEN] "…"', title: "the quoted words in The Warden's voice; unquoted words stay the narrator's" },
    { text: '[VALE over COMMS] "…"', title: "Vale's voice through the COMMS preset, quoted words only; nothing carries to the next paragraph" },
    { text: "[BEAT]", title: "a 0.8 s pause; the segment splits here" },
    { text: "[PAUSE 2.0]", title: "a pause of exactly n seconds, 0.2 to 3.5; the segment splits here" },
  ]);
});
it("shows at most three speaker tags, each hovering its display name, with the narrator reminder and the rule", () => {
  const legend = scriptMarkLegend(marks);
  expect(legend.narrator).toEqual({ text: "untagged = narrator", title: "a paragraph with no tag is read in the narrator's voice" });
  expect(legend.speakers).toEqual([{ text: "[WARDEN]", title: "The Warden" }, { text: "[VALE]", title: "Vale" }, { text: "[DOCK HAND PIM]", title: "Dock Hand Pim" }]);
  expect(legend.speakersNote).toBe("any voiced cast name, in caps");
  expect(scriptMarkLegend({ ...marks, speakers: [] }).speakers).toEqual([]);
});
it("hovers a preset with its note and chain, or the chain alone", () => {
  expect(scriptMarkLegend(marks).presets).toEqual([
    { label: "COMMS", title: "a radio link, ship to ship or ship to dock\nhighpass=f=400,lowpass=f=3000" },
    { label: "HALL", title: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" },
  ]);
});
it("says 'the speaker' in the hover when the examples fall back to NAME", () => {
  expect(scriptMarkLegend({ ...marks, speakers: [] }).examples[0]).toEqual({ text: '[NAME] "…"', title: "the quoted words in the speaker's voice; unquoted words stay the narrator's" });
});
```

Keep the existing tests on the placeholder, the main-cast pool and the empty table, adjusted to the new shape (`examples.map((e) => e.text)`).

- [ ] **Step 3: Write the failing page test** in `console/test/client/edit-page.test.tsx`: the `MARKS` fixture's COMMS gains `about: "a radio link, ship to ship or ship to dock"`, and the first legend test additionally asserts `within(legend).getByTitle("a radio link, ship to ship or ship to dock\nhighpass=f=400,lowpass=f=3000")` has text `COMMS`, `within(legend).getByText("[BEAT]")` has attribute `title` `"a 0.8 s pause; the segment splits here"`, and `within(legend).getByText("any voiced cast name, in caps")` is in the document. If the fixture has more than three speakers, assert the fourth tag is absent.

- [ ] **Step 4: Run and see them fail**

Run: the console runner on the three files.
Expected: typecheck fails on the new shape; the new tests fail.

- [ ] **Step 5: Implement.** `script-marks.ts` `presets(audio)`: read `audio["fxPresetNotes"]` as a loose object; attach `about` only when the note is a non-empty string (spread `...(about !== undefined ? { about } : {})`). `projections.ts`: the shape and texts above; the example speaker's name comes from the same pool entry as its tag. `Edit.tsx`: `<code title={e.title}>{e.text}</code>` for examples; `<code title={legend.narrator.title}>{legend.narrator.text}</code>`, the speakers, then `<span className="quiet">{legend.speakersNote}</span>`; presets as today with the new title. Update the doc comments (`scriptMarkLegend`'s and the block comment in `Edit.tsx`) so they describe the three-tag row and the hovers.

- [ ] **Step 6: Run the console typecheck and the whole console suite**

Run: `npm run build -w engine && npm run typecheck -w console && npm test -w console`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add console/shared/types.ts console/server/script-marks.ts console/src/projections.ts console/src/pages/Edit.tsx console/test/script-marks.test.ts console/test/client/projections.test.ts console/test/client/edit-page.test.tsx
git commit -m "console: hover texts on every legend item, three speaker examples instead of the roster (spec §5.6)"
```

---

## After the branch merges

Show side: Dead Light's `showrunner.json` gains `audio.fxPresetNotes` with the seven sentences of spec §5.2's table ("ship-to-ship or dock link; the Guild comms band…", and so on), after `fxPresets`. No outline changes. Production: `cd ~/GitHub/Showrunner-prod && git pull && npm ci && npm run build && (cd render && npm ci)`, then restart the console on 4410. After that restart no further restart is needed for a new preset.
