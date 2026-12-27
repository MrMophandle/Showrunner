# The `over` mark, follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two rulings Ryan gave on 2026-12-26 after PR #140 merged ("yes flag it, and re-read the table on each request"): a script tag that resolves to a cast entry with no usable voice becomes a script-gate finding with its own sentence and its own Add button, and the editor legend and the script-gate check read `showrunner.json` on every request so a new preset needs no console restart.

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

---

## File structure

- `console/shared/types.ts` — `ScriptFinding`'s speaker variant gains `why`.
- `console/server/script-marks.ts` — `scriptFindings` (widened test, `OutlineCastEntry[]`), `withCastLine` (writes `speaks` into an existing line), `currentShow` (per-request config), `scriptMarks` and `scriptCheck` use it.
- `console/src/pages/Gate.tsx` — the `ScriptFindings` component reads `why`.
- `console/test/script-marks.test.ts`, `console/test/client/gate-page.test.tsx` — extended.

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

## After the branch merges

Nothing on the show side: Dead Light's `showrunner.json` and outlines need no change. Production: `cd ~/GitHub/Showrunner-prod && git pull && npm ci && npm run build && (cd render && npm ci)`, then restart the console on 4410. After that restart no further restart is needed for a new preset.
