# The `over` mark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A script paragraph tagged `[NAME over PRESET]` keeps NAME's voice and runs its quoted words through a named ffmpeg filter preset; the script editor shows a quick reference of the marks with the show's real cast tags and real preset names; and a tag naming an unknown speaker or preset is a question at the script gate rather than a failed run.

**Architecture:** Prompt-only on the audio side (spec §4, approach A): the preset table is one new show-config key, `audio.fxPresets`, which the loader materialises with a `{}` default so the tts-script prompt can render it as `{{show.audio.fxPresets}}`; the agent writes the chain into the segment's existing `fx_override`. One regex in the manifest validator widens so a leaked `over` mark is caught. The console gains one read-only route that assembles cast tags and presets, a pure projection that composes the legend's lines, and a block on the editor page shown only for `script.md`.

**Tech Stack:** TypeScript strict/ESM (engine, console, tools), vitest, React + react-router, Hono; Python 3 + pytest for `scripts/`.

**Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md` (approved by Ryan 2026-12-26).

## Global Constraints

- No show's name in `engine/`, `scripts/`, `render/`, `tools/`, `console/`: this grep must print nothing — `grep -rniwE 'dead ?light|deadlight|sarn|sable|opha|cricket|remo|trent|ilvaren|coalvane|the mute|ansa|mardo' engine/ scripts/ render/ tools/ console/ --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=show-data --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.pytest_cache --exclude-dir=public`. Fixtures and the template prompt use Harbor Lights (Vale, the Warden, Pim, Maeve, Harbor).
- The mark grammar is `[NAME over PRESET]`: `over` lowercase, NAME and PRESET matched case-insensitively (spec §5.1). The mark governs only the quoted words of its paragraph; unquoted words stay the narrator's with no preset; nothing persists to the next paragraph.
- `fx_override` for an `over` segment = the speaker's own cast `fx` chain (when the voice block carries a non-empty one) + `,` + the preset's chain; or the preset's chain alone (spec §5.3). The agent never composes a filter.
- A preset named in the script and absent from the table is a HARD ERROR in the prompt: report, never guess, never drop silently (spec §5.3).
- No bracket mark is ever spoken (spec §2 anti-goal); the validator is the guarantee (spec §5.4).
- The seven initial presets, verbatim (spec §5.2), in this order: `COMMS` `highpass=f=400,lowpass=f=3000`; `SUIT` `highpass=f=500,lowpass=f=2600,acompressor=threshold=-18dB:ratio=6,volume=3dB`; `PA` `highpass=f=180,aecho=0.7:0.4:14|21:0.22|0.13`; `BULKHEAD` `lowpass=f=900,volume=-4dB`; `HALL` `aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000`; `LOG` `highpass=f=300,lowpass=f=4000,acrusher=bits=10:mix=0.3`; `BREAKING` `highpass=f=500,lowpass=f=2500,tremolo=f=9:d=0.5`.
- The editor legend appears only when the edited file's show-relative path ends in `script.md` (spec §5.6); the editor must never fail to open because the legend did.
- Commit messages end with the two trailers `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01K4ZqdsBoXVFn8SwDSWinC9`.

## Review Focus

1. A `showrunner.json` with no `audio` block at all: the loader must still answer `audio.fxPresets = {}` and the prompt must render `{}` rather than fail on a null hole. (Task 1 test "materialises fxPresets as {} when the audio block is absent".)
2. A preset whose chain is not a non-empty string (a number, null, an empty string): refused at config load by name, `audio.fxPresets.<NAME>`, never passed to ffmpeg. (Task 1 test "refuses a preset whose chain is not a non-empty string".)
3. A leaked mark in mixed case, `[Vale over COMMS]`, or with a multi-word name, `[DOCK HAND PIM over PA]`: both must fail the validator; a mark opens with a capital letter by the attribution law. (Task 2 tests.)
4. A cast index that cannot be read, or that names a speaker in `audio.mainCast` who has no entry: the marks route answers `speakers: []` or skips the name, and the editor still opens. (Task 3 tests "answers an empty speaker list when the cast index is unreadable" and "skips a main-cast name the index does not carry".)
5. An entry that speaks but whose voice is `null` (silent by design) or not LOCKED: not a tag the legend offers, because the tts-script agent would refuse it. (Task 3 test "lists only speaking entries whose voice is LOCKED".)
6. A tag the outline's `## Cast` already lists but the index does not yet carry: not a finding, because the cast guard and the Casting page already own that case; a finding here would make "Add" a no-op that never clears. (Task 5 test "is silent about a tag the outline already lists".)
7. "Add Johnny" clicked twice, or on an outline with no `## Cast` section: one line, not two; the section is created when absent. (Task 5 tests "appends once" and "creates the section".)

---

## File structure

- `engine/src/show-config.ts` — the `audio.fxPresets` row; the loader materialises and validates the key.
- `engine/test/show-config.test.ts` — the loader's tests.
- `tools/src/init/config.ts` — the template show's seven presets.
- `tools/test/config.test.ts` — asserts them.
- `tools/templates/prompts/tts-script.md` — the `over` rule for the template show (Harbor Lights names).
- `scripts/validate-manifest.py` — the widened leak regex; `scripts/tests/test_validate_manifest.py`.
- `console/shared/types.ts` — `ScriptMarks`.
- `console/server/script-marks.ts` (new) — `scriptMarks(ctx)`; `console/server/app.ts` — the route; `console/test/script-marks.test.ts` (new).
- `console/src/projections.ts` — `scriptMarkLegend`; `console/test/client/projections.test.ts`.
- `console/src/pages/Edit.tsx` — the block; `console/src/console.css`; `console/test/client/edit-page.test.tsx`.
- `console/server/script-marks.ts` — also `scriptFindings` and `addCastLine` (Task 5); `console/server/app.ts` — the `script-check` and `cast-line` routes; `console/src/pages/Gate.tsx` — the findings block and the approve confirm; `console/test/client/gate-page.test.tsx`.

---

### Task 1: The `audio.fxPresets` key, the template show's seven presets, and the template prompt's `over` rule

**Files:**
- Modify: `engine/src/show-config.ts` (row table after the `audio.castingLanguage` row at :108; the loader where `if (audio !== undefined) cfg.audio = audio;` sits at :252)
- Modify: `tools/src/init/config.ts:88-106` (the `audio` block)
- Modify: `tools/templates/prompts/tts-script.md` (the AUTHORING MARKS list at :65-96; the casting-rules `fx_override` sentence at :144-146)
- Test: `engine/test/show-config.test.ts`, `tools/test/config.test.ts`

**Interfaces:**
- Consumes: `optRec`, `ShowConfigError`, `SHOW_CONFIG_FILE` in `engine/src/show-config.ts`; `buildShowConfig(identity, cast)` in `tools/src/init/config.ts`.
- Produces: a loaded `ShowConfig` always carries `audio.fxPresets: Record<string, string>` (`{}` when the config names none). Tasks 3 reads it as `ctx.show.audio?.["fxPresets"]`.

- [ ] **Step 1: Write the failing loader tests** in `engine/test/show-config.test.ts`, inside the existing top-level `describe` beside the `agents.autoRetryWeeklyUtilizationMax` test (which shows the `root(good)` helper):

```ts
it("materialises audio.fxPresets as {} when the audio block is absent, keeps a configured table, and refuses a bad one by name", async () => {
  // The tts-script prompt renders {{show.audio.fxPresets}}, and prompt-template refuses a null
  // hole, so the loader answers {} rather than leaving the key absent (spec 2026-12-26 §5.2).
  expect((await loadShowConfig(await root(good))).audio?.["fxPresets"]).toEqual({});
  expect((await loadShowConfig(await root({ ...good, audio: { sampleRate: 24000 } }))).audio?.["fxPresets"]).toEqual({});
  const table = { COMMS: "highpass=f=400,lowpass=f=3000", HALL: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" };
  const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresets: table } }));
  expect(cfg.audio?.["fxPresets"]).toEqual(table);
  // The rest of the audio bag is untouched by the materialisation.
  expect((await loadShowConfig(await root({ ...good, audio: { sampleRate: 24000, fxPresets: table } }))).audio?.["sampleRate"]).toBe(24000);
  for (const bad of [3, null, "", true, ["x"]]) {
    const dir = await root({ ...good, audio: { fxPresets: { COMMS: bad } } });
    await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(ShowConfigError);
    await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(/audio\.fxPresets\.COMMS/);
  }
  // A table that is not an object is refused by the table's name.
  await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: "COMMS" } }))).rejects.toThrow(/audio\.fxPresets/);
  await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: ["COMMS"] } }))).rejects.toThrow(/audio\.fxPresets/);
});
it("carries an audio.fxPresets row defaulted to {}", () => {
  expect(SHOW_CONFIG_KEYS.find((k) => k.path === "audio.fxPresets")?.default).toEqual({});
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd engine && npx vitest run test/show-config.test.ts`
Expected: FAIL — `audio.fxPresets` is `undefined`, and no row exists.

- [ ] **Step 3: Implement in `engine/src/show-config.ts`**

Add the row after `audio.castingLanguage`:
`{ path: "audio.fxPresets", requiredBy: "none", default: {}, readBy: "tools/templates/prompts/tts-script.md through {{show.audio.fxPresets}} (engine/src/prompt-template.ts renders the object as JSON — the loader below materialises {} so the prompt never renders a hole); console/server/script-marks.ts (the editor's marks legend). A table of preset name → ffmpeg -af chain for the script's [NAME over PRESET] mark (spec 2026-12-26 §5.2)" }`.

In the loader, replace `if (audio !== undefined) cfg.audio = audio;` with a materialisation: `cfg.audio = { ...(audio ?? {}), fxPresets: fxPresets(audio) }`, where a new private `function fxPresets(audio: Record<string, unknown> | undefined): Record<string, string>` returns `{}` when `audio` is undefined or carries no `fxPresets`, throws `ShowConfigError` with message `` `${SHOW_CONFIG_FILE}: audio.fxPresets must be an object of preset name → filter chain` `` when the value is not a plain object (arrays included), and throws `` `${SHOW_CONFIG_FILE}: audio.fxPresets.${name} must be a non-empty string (an ffmpeg -af filter chain)` `` for any value that is not a non-empty string. Update the `audio?: Record<string, unknown>` field's comment: the loader validates exactly one key inside it, `fxPresets`, and materialises the bag so that key is always answered; the field stays optional for hand-built configs.

- [ ] **Step 4: Run the engine suite**

Run: `cd engine && npm run typecheck && npx vitest run`
Expected: PASS, including the `SHOW_CONFIG_KEYS` "has no duplicate paths" test.

- [ ] **Step 5: Write the failing tools test** in `tools/test/config.test.ts` beside the `audio.mainCast` test:

```ts
it("ships the seven house fx presets under audio.fxPresets, in the spec's order", () => {
  expect(Object.entries(at(config, "audio.fxPresets") as Record<string, string>)).toEqual([
    ["COMMS", "highpass=f=400,lowpass=f=3000"],
    ["SUIT", "highpass=f=500,lowpass=f=2600,acompressor=threshold=-18dB:ratio=6,volume=3dB"],
    ["PA", "highpass=f=180,aecho=0.7:0.4:14|21:0.22|0.13"],
    ["BULKHEAD", "lowpass=f=900,volume=-4dB"],
    ["HALL", "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000"],
    ["LOG", "highpass=f=300,lowpass=f=4000,acrusher=bits=10:mix=0.3"],
    ["BREAKING", "highpass=f=500,lowpass=f=2500,tremolo=f=9:d=0.5"],
  ]);
});
```

- [ ] **Step 6: Run it to verify it fails**, then add `fxPresets: { … the seven … }` to the `audio` block of `buildShowConfig` in `tools/src/init/config.ts` after `castingLanguage`, with a two-line comment: a preset is a channel or a room (how a line reaches the listener), named by the script's `[NAME over PRESET]` mark; a character's own treatment lives in the cast entry and the preset stacks on it.

Run: `cd tools && npm run typecheck && npx vitest run`
Expected: PASS (if `init-exercise.test.ts` asserts the whole audio block, extend its expectation rather than weakening it).

- [ ] **Step 7: Teach the template prompt** `tools/templates/prompts/tts-script.md`. Insert a third numbered item after item 2 (`[BEAT]` and `[PAUSE n]`, which ends at the "report it, never clamp it silently." line), with this exact copy:

```
  **3. `[NAME over PRESET]` — a channel or a room for the quoted words.**
  `[VALE over COMMS]` gives the paragraph's QUOTED words to Vale exactly
  as `[VALE]` does, and in addition gives each of those quote segments an
  `fx_override`: the speaker's own cast `fx` chain when the voice block
  carries a non-empty one, then a comma, then the preset's chain — or
  the preset's chain alone when the speaker has no fx. The character's
  treatment comes first and the channel second, so a translator voice
  over comms still sounds like a translator. Copy both chains VERBATIM;
  never compose or edit a filter. Unquoted words in the paragraph stay
  the narrator's and take no preset. Nothing persists: the next
  paragraph, tagged or not, is clean. `over` is lowercase; the name and
  the preset are matched without regard to case. The presets are the
  show's, rendered here from `audio.fxPresets` in the show config:

  {{show.audio.fxPresets}}

  A preset named in the script and absent from that table is a HARD
  ERROR — stop and report the paragraph and the name; never guess a
  chain and never drop the mark silently. An empty table makes every
  `over` mark a hard error. Strip the whole mark, `over` and preset
  included, from `text` like every other mark.
```

Also change the opening sentence of the AUTHORING MARKS bullet from "two kinds of square-bracket mark" to "three kinds of square-bracket mark", and change the casting-rules sentence "fx_override remains available for physical spaces only (enclosed comms, a PA) per scene context." to "fx_override is written for an `over` mark (AUTHORING MARKS, item 3) and otherwise for physical spaces only (enclosed comms, a PA) per scene context."

- [ ] **Step 8: Prove the template renders** against a loaded config. Find where the tools suite renders the template prompts (`grep -rn "tts-script.md" tools/test engine/test`); if a test renders them with a hand-built `ShowConfig`, give that fixture `audio: { fxPresets: {} }` rather than relaxing the renderer. Run `cd tools && npx vitest run` and `cd engine && npx vitest run`. Expected: PASS. Run the show-name grep from Global Constraints. Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add engine/src/show-config.ts engine/test/show-config.test.ts tools/src/init/config.ts tools/test/config.test.ts tools/templates/prompts/tts-script.md
git commit -m "feat: audio.fxPresets — the [NAME over PRESET] mark's table, defaulted by the loader, shipped with seven house presets, taught to the template tts-script prompt"
```

---

### Task 2: The validator catches a leaked `over` mark

**Files:**
- Modify: `scripts/validate-manifest.py:98` (the leak regex)
- Test: `scripts/tests/test_validate_manifest.py` (beside `test_a_leaked_authoring_mark_fails` at :227)

**Interfaces:**
- Consumes: the test module's `GOOD`, `_episode`, `_run` helpers.
- Produces: nothing other tasks consume.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_leaked_over_mark_fails_whatever_its_case(show_root: Path) -> None:
    # The old pattern matched all-caps tokens only; `over` is lowercase by the mark's grammar
    # (spec 2026-12-26 §5.1), so a leaked `[VALE over COMMS]` was read aloud.
    for mark in ("[VALE over COMMS]", "[Vale over COMMS]", "[DOCK HAND PIM over PA]"):
        leaked = [dict(GOOD[0]), dict(GOOD[1], text=f"{mark} You are late, keeper.")]
        _episode(show_root, leaked, ("narrator", "Maeve"))
        done = _run(show_root, "ep01")
        assert done.returncode != 0, mark
        assert "authoring mark leaked" in done.stdout, mark


def test_a_bracket_that_opens_lowercase_is_not_a_mark(show_root: Path) -> None:
    # Prose may carry an editorial bracket; the law says a mark opens with a capital letter.
    ok = [dict(GOOD[0], text="The lamp [sic] turned over the water."), dict(GOOD[1])]
    _episode(show_root, ok, ("narrator", "Maeve"))
    done = _run(show_root, "ep01")
    assert done.returncode == 0, done.stdout + done.stderr
```

- [ ] **Step 2: Run them to verify the first fails**

Run: `cd scripts && python3 -m pytest tests/test_validate_manifest.py -k "leaked_over or opens_lowercase" -v`
Expected: the `over` test FAILS (return code 0, no "authoring mark leaked"); the lowercase test passes already.

- [ ] **Step 3: Widen the regex** at `scripts/validate-manifest.py:98` to `r"\[[A-Z][^\]]*\]"` and extend the comment above it: the script's three mark kinds all open with a capital letter — `[SPEAKER]`, `[SPEAKER over PRESET]`, `[BEAT]`/`[PAUSE n]` — and the old all-caps class let an `over` mark through because `over` is lowercase (spec 2026-12-26 §5.4).

- [ ] **Step 4: Run the scripts suite**

Run: `cd scripts && python3 -m pytest tests/test_validate_manifest.py -v`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/validate-manifest.py scripts/tests/test_validate_manifest.py
git commit -m "fix: validate-manifest catches a leaked [NAME over PRESET] mark — the leak regex now matches any bracket that opens with a capital"
```

---

### Task 3: `GET /api/shows/:show/script-marks` — the cast tags, the presets, the pause range

**Files:**
- Modify: `console/shared/types.ts` (after `FileWritten` at :520)
- Create: `console/server/script-marks.ts`
- Modify: `console/server/app.ts` (register the route beside `/slate` at :1079; import beside `slateRows` at :22)
- Test: `console/test/script-marks.test.ts` (new; model it on `console/test/slate.test.ts`'s `describe("GET /slate")`)

**Interfaces:**
- Consumes: `loadCastIndex(showRoot, show)`, `castKey(index, name)`, `voiceReady(entry)`, `CastIndexError` from `@showrunner/engine` (`engine/src/cast.ts`); `ctx.show.audio?.["fxPresets"]` (always present after Task 1), `ctx.show.audio?.["mainCast"]`, `ctx.show.audio?.["narratorSpeakerKey"]`, `ctx.show.audio?.["authoredPauseRangeSeconds"]`.
- Produces, in `console/shared/types.ts`:

```ts
/** What the script editor's marks legend is built from (spec 2026-12-26 §5.6): every cast entry a
 *  `[TAG]` may name, the show's fx presets by name, and the authored-pause range. `tag` is the
 *  entry's display name in caps — what the attribution law and the tts-script agent match on.
 *  `main` marks a member of `audio.mainCast`, and the list is main cast first in config order,
 *  then the rest by name. The narrator is never listed: untagged means narrator. */
export interface ScriptMarks {
  speakers: { tag: string; name: string; main: boolean }[];
  presets: { name: string; chain: string }[];
  pauseRange: [number, number];
}
```

and in `console/server/script-marks.ts`: `export async function scriptMarks(ctx: ShowContext): Promise<ScriptMarks>`.

- [ ] **Step 1: Write the failing route tests** in `console/test/script-marks.test.ts`. The fixture show comes from `makeShow()` (`test/helpers.ts`), whose `showrunner.json` has no `audio` block; tests that need one rewrite the file with `writeIn(root, "showrunner.json", JSON.stringify({ …the same five keys makeShow writes…, audio: { … } }))` before `appWith(root)`. The base url is `` `http://local/api/shows/${SHOW_KEY_FIXTURE}/script-marks` ``.

```ts
const locked = { ref: "r", ref_text: "t", direction: "d", status: "LOCKED" };
const CAST = {
  narrator: { name: "Narrator", kind: "voice", speaks: true, voice: locked },
  vale: { name: "Vale", kind: "human", speaks: true, voice: locked },
  "the-warden": { name: "The Warden", kind: "human", speaks: true, voice: locked },
  "dock-hand-pim": { name: "Dock Hand Pim", kind: "human", speaks: true, voice: locked },
  maeve: { name: "Maeve", kind: "human", speaks: true, voice: { ...locked, status: "candidate" } },
  gull: { name: "The Gull", kind: "animal", speaks: true, silent: true, voice: null },
  harbor: { name: "Harbor", kind: "place", speaks: false },
};
const AUDIO = {
  mainCast: ["narrator", "Warden", "Vale", "Nobody Filed"],
  narratorSpeakerKey: "narrator",
  authoredPauseRangeSeconds: [0.2, 3.5],
  fxPresets: { COMMS: "highpass=f=400,lowpass=f=3000", HALL: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" },
};

async function marksShow(opts: { cast?: unknown; audio?: Record<string, unknown>; rawIndex?: string; noIndex?: boolean } = {}) {
  const root = await makeShow();
  if (opts.audio !== undefined) {
    await writeIn(root, "showrunner.json", JSON.stringify({
      showName: "Harbor Light", showSlug: "HarborLight", promptsDir: "prompts",
      models: { medium: "m", large: "l", writer: "w" }, airMap: {}, output: { nasRoot: path.join(root, "nas") },
      audio: opts.audio,
    }));
  }
  if (opts.rawIndex !== undefined) await writeIn(root, "Canon/cast.json", opts.rawIndex);
  else if (opts.cast !== undefined) await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: opts.cast }));
  if (opts.noIndex) await rm(path.join(root, "Canon/cast.json"));
  const w = await appWith(root);
  return createApp(w.shows, w.stores, {});
}
async function marks(app: Hono<ShowVars>): Promise<ScriptMarks> {
  const res = await app.request(base);
  expect(res.status).toBe(200);
  return await res.json() as ScriptMarks;
}

describe("GET /script-marks", () => {
  it("lists main cast first in config order, then the rest by name, with tags in caps, and the presets in table order", async () => {
    const body = await marks(await marksShow({ cast: CAST, audio: AUDIO }));
    // The Warden's tag is WARDEN: the tag is the entry's name in caps with a leading "The " dropped,
    // which is what `slugName` drops too, so `[WARDEN]` and `[THE WARDEN]` both resolve.
    expect(body.speakers).toEqual([
      { tag: "WARDEN", name: "The Warden", main: true },
      { tag: "VALE", name: "Vale", main: true },
      { tag: "DOCK HAND PIM", name: "Dock Hand Pim", main: false },
    ]);
    expect(body.presets).toEqual([
      { name: "COMMS", chain: "highpass=f=400,lowpass=f=3000" },
      { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" },
    ]);
    expect(body.pauseRange).toEqual([0.2, 3.5]);
  });
  it("skips a main-cast name the index does not carry, lists only LOCKED speaking voices, and never lists the narrator", async () => {
    const body = await marks(await marksShow({ cast: CAST, audio: AUDIO }));
    const tags = body.speakers.map((s) => s.tag);
    expect(tags).not.toContain("NOBODY FILED");
    expect(tags).not.toContain("MAEVE");      // voice status "candidate", not LOCKED
    expect(tags).not.toContain("GULL");       // silent by design: voice null
    expect(tags).not.toContain("HARBOR");     // speaks: false
    expect(tags).not.toContain("NARRATOR");   // untagged means narrator
  });
  it("answers an empty speaker list when the cast index is unreadable, and when it is absent", async () => {
    expect((await marks(await marksShow({ rawIndex: "not json", audio: AUDIO }))).speakers).toEqual([]);
    expect((await marks(await marksShow({ noIndex: true, audio: AUDIO }))).speakers).toEqual([]);
  });
  it("defaults pauseRange to [0.2, 3.5] and presets to [] when the config has no audio block", async () => {
    const body = await marks(await marksShow({ cast: CAST }));
    expect(body.pauseRange).toEqual([0.2, 3.5]);
    expect(body.presets).toEqual([]);
    expect(body.speakers.map((s) => s.tag)).toEqual(["DOCK HAND PIM", "VALE", "WARDEN"]);   // no main cast: all by name
  });
});
```

Imports: `rm` from `node:fs/promises`, `Hono` and `ShowVars` as `test/slate.test.ts` or `test/app.test.ts` import them, `createApp`, `appWith`, `makeShow`, `writeIn`, `SHOW_KEY_FIXTURE` from `./helpers.js`, `ScriptMarks` from `../shared/types.js`.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd console && npx vitest run test/script-marks.test.ts`
Expected: FAIL — 404 from the unregistered route.

- [ ] **Step 3: Add `ScriptMarks`** to `console/shared/types.ts` as given in Interfaces.

- [ ] **Step 4: Implement `scriptMarks(ctx)`** in `console/server/script-marks.ts`:

- `presets`: `Object.entries(ctx.show.audio?.["fxPresets"] ?? {})` filtered to string values, in table order.
- `pauseRange`: `audio.authoredPauseRangeSeconds` when it is a two-number array, else `[0.2, 3.5]`.
- `speakers`: `loadCastIndex(ctx.showRoot, ctx.show)` inside `try`; on `undefined` or any thrown error (a `CastIndexError`, an unreadable file) return `speakers: []` — the legend is a convenience and the editor must open regardless (spec §5.6). Otherwise: eligible entries are those with `speaks === true`, `voiceReady(entry)`, and key !== `audio.narratorSpeakerKey` (default `"narrator"`). Main cast first: for each name in `audio.mainCast` (strings only) resolve `castKey(index, name)`; include it once if eligible, `main: true`, skipping unresolved names and duplicates. Then every remaining eligible entry sorted by `name` with `localeCompare`, `main: false`. `tag` = the entry's `name` with a leading `the ` (case-insensitive) removed, trimmed, upper-cased.
- Module doc comment in the style of `console/server/slate.ts`: what it is for, the one rule for a tag, why failures are empty lists.

- [ ] **Step 5: Register the route** in `console/server/app.ts` beside `/slate`: `app.get("/api/shows/:show/script-marks", async (c) => c.json(await scriptMarks(c.get("ctx"))));` with a two-line comment: read-only; what the script editor's legend reads; never non-200 for a readable show.

- [ ] **Step 6: Run the console suite**

Run: `cd console && npm run typecheck && npx vitest run`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add console/shared/types.ts console/server/script-marks.ts console/server/app.ts console/test/script-marks.test.ts
git commit -m "feat(console): GET /script-marks — the cast tags, fx presets and pause range the script editor's legend is built from"
```

---

### Task 4: The marks legend on the script editor

**Files:**
- Modify: `console/src/projections.ts` (new export near `goBackPreviewLines` at :897)
- Modify: `console/src/pages/Edit.tsx` (a second `useApi` beside `file` at :50; the block between `</header>` and the `conflict` notice at :190-193)
- Modify: `console/src/console.css` (beside the `.editor-*` rules at :532-538)
- Test: `console/test/client/projections.test.ts`, `console/test/client/edit-page.test.tsx`

**Interfaces:**
- Consumes: `ScriptMarks` (Task 3); the route `/api/shows/:show/script-marks` (Task 3); `useApi<T>(path: string | null)` and `showPath`/`showHref` in `console/src/api.ts`.
- Produces, in `console/src/projections.ts`:

```ts
export interface ScriptMarkLegend {
  /** The example marks, in order: a plain tag, an `over` tag (absent when there are no presets), `[BEAT]`, `[PAUSE 2.0]`. */
  examples: string[];
  /** The speaker tags, bracketed, main cast first. Empty when the index gave none. */
  speakers: string[];
  /** One per preset: the name to show, and the chain for the title tooltip. */
  presets: { label: string; title: string }[];
  /** `pause 0.2–3.5 s` from the range. */
  pauseLine: string;
  /** The sentence shown in place of the presets when the table is empty. */
  noPresetsLine: string;
}
export function scriptMarkLegend(marks: ScriptMarks): ScriptMarkLegend;
```

- [ ] **Step 1: Write the failing projection tests** in `console/test/client/projections.test.ts`:

```ts
describe("scriptMarkLegend", () => {
  const marks: ScriptMarks = {
    speakers: [{ tag: "WARDEN", name: "The Warden", main: true }, { tag: "VALE", name: "Vale", main: true }, { tag: "DOCK HAND PIM", name: "Dock Hand Pim", main: false }],
    presets: [{ name: "COMMS", chain: "highpass=f=400,lowpass=f=3000" }, { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" }],
    pauseRange: [0.2, 3.5],
  };
  it("builds the examples from the first two main-cast tags and the first preset", () => {
    expect(scriptMarkLegend(marks).examples).toEqual(['[WARDEN] "…"', '[VALE over COMMS] "…"', "[BEAT]", "[PAUSE 2.0]"]);
  });
  it("brackets every speaker tag in order", () => {
    expect(scriptMarkLegend(marks).speakers).toEqual(["[WARDEN]", "[VALE]", "[DOCK HAND PIM]"]);
  });
  it("labels each preset by name with the chain as its title, and words the pause range", () => {
    const legend = scriptMarkLegend(marks);
    expect(legend.presets).toEqual([{ label: "COMMS", title: "highpass=f=400,lowpass=f=3000" }, { label: "HALL", title: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" }]);
    expect(legend.pauseLine).toBe("pause 0.2–3.5 s");
  });
  it("with no presets drops the over example and says where to add one", () => {
    const legend = scriptMarkLegend({ ...marks, presets: [] });
    expect(legend.examples).toEqual(['[WARDEN] "…"', "[BEAT]", "[PAUSE 2.0]"]);
    expect(legend.noPresetsLine).toBe("none defined — add one to audio.fxPresets in showrunner.json");
  });
  it("with one speaker uses it for both examples; with none falls back to NAME", () => {
    expect(scriptMarkLegend({ ...marks, speakers: [marks.speakers[0]!] }).examples.slice(0, 2)).toEqual(['[WARDEN] "…"', '[WARDEN over COMMS] "…"']);
    expect(scriptMarkLegend({ ...marks, speakers: [] }).examples.slice(0, 2)).toEqual(['[NAME] "…"', '[NAME over COMMS] "…"']);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**, then implement `scriptMarkLegend` in `console/src/projections.ts` per the Interfaces block. The two example tags are the first two speakers in list order (main cast leads it); with one speaker, that one twice; with none, `NAME`. The pause line uses an en dash between the two numbers.

Run: `cd console && npx vitest run test/client/projections.test.ts`
Expected: PASS.

- [ ] **Step 3: Write the failing page tests** in `console/test/client/edit-page.test.tsx`. Extend `stubFetch` so a `GET` of `/api/shows/harbor/script-marks` answers `{ speakers: [{ tag: "VALE", name: "Vale", main: true }, { tag: "DOCK HAND PIM", name: "Dock Hand Pim", main: false }], presets: [{ name: "COMMS", chain: "highpass=f=400,lowpass=f=3000" }], pauseRange: [0.2, 3.5] }` (keep the 404 fallback for everything else). Add a `mount(path = SCRIPT_PATH)` variant, or a second route constant for `Episodes/s02e01/outline.md`, so a test can mount the editor on the outline.

```ts
it("shows the marks legend on a script, with the show's own tags and presets", async () => {
  stubFetch(() => new Response("{}", { status: 200 }));
  mount();
  const legend = await screen.findByRole("group", { name: "Marks" });   // the <details> carries aria-label="Marks"
  expect(within(legend).getByText('[VALE over COMMS] "…"')).toBeInTheDocument();
  expect(within(legend).getByText("[DOCK HAND PIM]")).toBeInTheDocument();
  expect(within(legend).getByTitle("highpass=f=400,lowpass=f=3000")).toHaveTextContent("COMMS");
  expect(within(legend).getByText("untagged = narrator")).toBeInTheDocument();
  expect(legend).toHaveAttribute("open");
});
it("shows no legend on the outline, and never asks for the marks", async () => {
  const fetchMock = stubFetch(() => new Response("{}", { status: 200 }));
  mountAt("Episodes/s02e01/outline.md");
  await screen.findByDisplayValue(TEXT);   // adapt: the outline route must serve a FileRead too
  expect(screen.queryByRole("group", { name: "Marks" })).toBeNull();
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain("/api/shows/harbor/script-marks");
});
it("still opens the editor when the marks route fails", async () => {
  // stub the marks url to answer 500; the box must still hold TEXT and no legend is drawn
});
```

The file's `mount(canAct = true)` helper is at :93 and mounts the editor at `EDIT_HREF`. Add `mountAt(showRelative: string, canAct = true)` beside it that mounts at `/shows/harbor/episodes/s02e01/runs/r1/edit/${showRelative}` with the same route element, and make `stubFetch` answer a `GET` of any url that starts with `/api/shows/harbor/episodes/s02e01/runs/r1/files/` with the `FileRead` for `disk`, keeping `FILE_URL` for the POST. The third test stubs the marks url to answer `new Response("{}", { status: 500 })` and asserts `await screen.findByDisplayValue(TEXT)` resolves and `screen.queryByRole("group", { name: "Marks" })` is null.

- [ ] **Step 4: Run them to verify they fail**

Run: `cd console && npx vitest run test/client/edit-page.test.tsx`
Expected: the three new tests FAIL (no group named "Marks"; the marks url is never fetched is trivially true, so write that assertion second).

- [ ] **Step 5: Implement the block in `console/src/pages/Edit.tsx`**

- `const isScript = showRelative.endsWith("script.md");` and `const marks = useApi<ScriptMarks>(isScript ? showPath(showKey, "/script-marks") : null);` (`showPath` is exported from `../api.js` at :43).
- Render, after `</header>` and before the `conflict` notice, only when `isScript && marks.data !== null`: `const legend = scriptMarkLegend(marks.data)`, then

```tsx
<details className="marks-legend" open aria-label="Marks">
  <summary>Marks</summary>
  <div className="marks-row"><span className="quiet">Marks</span>{legend.examples.map((e) => <code key={e}>{e}</code>)}<span className="quiet">({legend.pauseLine})</span></div>
  <div className="marks-row"><span className="quiet">Speakers</span><code>untagged = narrator</code>{legend.speakers.map((s) => <code key={s}>{s}</code>)}</div>
  <div className="marks-row"><span className="quiet">Presets</span>{legend.presets.length === 0 ? <span className="quiet">{legend.noPresetsLine}</span> : legend.presets.map((p) => <code key={p.label} title={p.title}>{p.label}</code>)}</div>
</details>
```

A marks fetch error draws nothing (the editor is not the legend's hostage, spec §5.6). Add a doc comment on the block naming the spec section and the `script.md` rule.

- [ ] **Step 6: Style it** in `console/src/console.css` beside the `.editor-*` rules: `.marks-legend` uses the `.editor-notice` look (same background, border, radius, padding); `.marks-legend summary` is `cursor: pointer` in `var(--text-dim)`; `.marks-row` is `display: flex; flex-wrap: wrap; gap: 0.4rem 0.6rem; align-items: baseline;` with the first `.quiet` child given a fixed `min-width: 5rem`; `.marks-row code` inherits the page's existing `code` style. No new colour.

- [ ] **Step 7: Run the console suite and the grep**

Run: `cd console && npm run typecheck && npx vitest run`; then the show-name grep from Global Constraints.
Expected: PASS; grep prints nothing.

- [ ] **Step 8: Commit**

```bash
git add console/src/projections.ts console/src/pages/Edit.tsx console/src/console.css console/test/client/projections.test.ts console/test/client/edit-page.test.tsx
git commit -m "feat(console): the marks legend on the script editor — the show's cast tags, its fx presets and the pause range, shown only for script.md"
```

---

### Task 5: The script-gate check — "add this character, or was it a typo?"

**Files:**
- Modify: `console/shared/types.ts` (after `ScriptMarks`)
- Modify: `console/server/script-marks.ts` (two more exports)
- Modify: `console/server/app.ts` (two routes beside the `files/*` POST at :1279)
- Modify: `console/src/pages/Gate.tsx` (a block between the artifacts and the notes box; the approve handler at :233; the SSE effect at :206)
- Modify: `console/src/console.css`
- Test: `console/test/script-marks.test.ts` (extend), `console/test/client/gate-page.test.tsx` (extend)

**Interfaces:**
- Consumes: `castKey`, `slugName`, `parseCastSection`, `loadCastIndex`, `hashFile` from `@showrunner/engine`; `writeAtomically` from `./artifacts.js`; `readLock` from `./workers.js`; `gateView` from `./gates.js`; `store.publishFile`; `checkIds`, `readJsonBody` in `app.ts`; `post`, `useApi`, `editHref` in `src/api.ts`.
- Produces, in `console/shared/types.ts`:

```ts
/** One thing the script names that the show does not know (spec 2026-12-26 §5.7). `line` is the
 *  1-based line of the paragraph that carries the mark. A speaker finding resolves to no cast
 *  entry and to no outline `## Cast` line; a preset finding names no key of `audio.fxPresets`. */
export type ScriptFinding =
  | { kind: "speaker"; tag: string; name: string; line: number }
  | { kind: "preset"; preset: string; tag: string; line: number; presets: string[] };
export interface ScriptCheck { findings: ScriptFinding[] }
```

and in `console/server/script-marks.ts`:

```ts
/** The marks a script carries: one per paragraph that opens with a bracket tag that is not BEAT or PAUSE. */
export function scriptTags(script: string): { tag: string; preset?: string; line: number }[];
export function scriptFindings(script: string, index: CastIndex | undefined, outlineCast: string[], presets: Record<string, string>): ScriptFinding[];
/** Appends `- <name> (guest, speaks)` to the outline's `## Cast` (created at the end when absent). Returns the new text. Idempotent on an already-listed name (by slugName). */
export function withCastLine(outline: string, name: string): string;
/** `[DOCK HAND PIM]` → "Dock Hand Pim". */
export function tagToName(tag: string): string;
export async function scriptCheck(ctx: ShowContext, store: RunStore, episodeId: string, runId: string): Promise<ScriptCheck>;
```

- [ ] **Step 1: Write the failing pure tests** in `console/test/script-marks.test.ts`:

```ts
describe("scriptTags", () => {
  it("reads a plain tag, an over tag and the line, and ignores BEAT and PAUSE", () => {
    const script = '## SCENE ONE\n\n[VALE] "Late again."\n\nHe waited. [BEAT] Nothing.\n\n[PAUSE 2.0]\n\n[Dock Hand Pim over comms] "Tide is turning."\n';
    expect(scriptTags(script)).toEqual([{ tag: "VALE", line: 3 }, { tag: "Dock Hand Pim", preset: "comms", line: 9 }]);
  });
});
describe("scriptFindings", () => {
  const index = { version: 1, cast: { vale: { name: "Vale", kind: "human", speaks: true }, "the-warden": { name: "The Warden", kind: "human", speaks: true } } };
  const presets = { COMMS: "highpass=f=400,lowpass=f=3000", HALL: "aecho=0.8" };
  it("flags a tag that resolves to nobody, with its title-cased name", () => {
    expect(scriptFindings('[JOHNNY] "Hey."\n', index, [], presets)).toEqual([{ kind: "speaker", tag: "JOHNNY", name: "Johnny", line: 1 }]);
  });
  it("resolves tags the way the index does: THE WARDEN, WARDEN and vale are all known", () => {
    expect(scriptFindings('[THE WARDEN] "a"\n\n[WARDEN] "b"\n\n[vale] "c"\n', index, [], presets)).toEqual([]);
  });
  it("is silent about a tag the outline already lists", () => {
    expect(scriptFindings('[JOHNNY] "Hey."\n', index, ["Johnny"], presets)).toEqual([]);
  });
  it("flags an unknown preset case-insensitively and names the table", () => {
    expect(scriptFindings('[VALE over BOMMS] "x"\n\n[VALE over comms] "y"\n', index, [], presets))
      .toEqual([{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 1, presets: ["COMMS", "HALL"] }]);
  });
  it("flags both halves of one mark when both are unknown", () => {
    expect(scriptFindings('[JOHNNY over BOMMS] "x"\n', index, [], presets).map((f) => f.kind)).toEqual(["speaker", "preset"]);
  });
  it("treats a missing index as knowing nobody", () => {
    expect(scriptFindings('[VALE] "x"\n', undefined, [], presets)).toEqual([{ kind: "speaker", tag: "VALE", name: "Vale", line: 1 }]);
  });
});
describe("withCastLine", () => {
  it("appends to an existing ## Cast section, once", () => {
    const outline = "# Outline\n\n## Cast\n- Vale (lead, speaks)\n\n## Beats\n- one\n";
    const once = withCastLine(outline, "Johnny");
    expect(once).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Johnny (guest, speaks)\n\n## Beats\n- one\n");
    expect(withCastLine(once, "Johnny")).toBe(once);
    expect(withCastLine(once, "JOHNNY")).toBe(once);
  });
  it("creates the section at the end when the outline has none", () => {
    expect(withCastLine("# Outline\n\n## Beats\n- one\n", "Johnny")).toBe("# Outline\n\n## Beats\n- one\n\n## Cast\n- Johnny (guest, speaks)\n");
  });
});
describe("tagToName", () => {
  it("title-cases each word", () => { expect(tagToName("DOCK HAND PIM")).toBe("Dock Hand Pim"); expect(tagToName("johnny")).toBe("Johnny"); });
});
```

- [ ] **Step 2: Run them to verify they fail**, then implement the four pure functions in `console/server/script-marks.ts`. `scriptTags` matches a paragraph's first line against `/^\[([^\]]+)\]/` and splits the inside on `\s+over\s+` (case-insensitive `over`); it drops `BEAT` and `PAUSE …`. `scriptFindings` resolves a tag with `castKey(index, tag)` when `index` is defined, else nobody; an outline name matches when `slugName(name) === slugName(tag)`; a preset matches when some table key equals the preset ignoring case; one speaker finding and one preset finding at most per mark, speaker first. `withCastLine` finds the `## Cast` heading line, then the end of its section (the next heading or EOF, trailing blank lines excluded), and inserts the line there; absent the heading it appends `\n## Cast\n- <name> (guest, speaks)\n`, ensuring exactly one blank line before the heading.

Run: `cd console && npx vitest run test/script-marks.test.ts`
Expected: PASS.

- [ ] **Step 3: Write the failing route tests** in the same file, using Task 3's `marksShow` plus `seedRun`/`writeIn` from `./helpers.js`:

```ts
describe("GET /script-check and POST /cast-line", () => {
  const SCRIPT = "Episodes/s02e01/script.md";
  const OUTLINE = "Episodes/s02e01/outline.md";
  async function atScriptGate(script: string, outline = "# Outline\n\n## Cast\n- Vale (lead, speaks)\n") {
    const root = await makeShow();
    await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: CAST }));
    await writeIn(root, "showrunner.json", /* makeShow's five keys + */ JSON.stringify({ ..., audio: AUDIO }));
    await writeIn(root, SCRIPT, script);
    await writeIn(root, OUTLINE, outline);
    await seedRun(root, "s02e01", "r1", [
      { kind: "run_started", payload: { pipeline: "episode", episodeId: "s02e01" } },
      { stepId: "script-gate", kind: "gate_opened", payload: { attempt: 1, message: "Approve script-gate." } },
    ]);
    const w = await appWith(root);
    return { root, app: createApp(w.shows, w.stores, {}), store: w.stores.get(SHOW_KEY_FIXTURE)! };
  }
  const check = `http://local/api/shows/${SHOW_KEY_FIXTURE}/episodes/s02e01/runs/r1/script-check`;
  const castLine = `http://local/api/shows/${SHOW_KEY_FIXTURE}/episodes/s02e01/runs/r1/cast-line`;

  it("lists the script's unknown speakers and presets at the script gate", …)   // '[JOHNNY] "Hey guys!"\n\n[VALE over BOMMS] "x"\n' → two findings as scriptFindings gives them
  it("answers an empty list when the open gate is not the script gate", …)      // seed gate_opened on outline-gate instead → { findings: [] }
  it("answers an empty list when no gate is open", …)                            // no gate_opened → { findings: [] }
  it("POST cast-line appends the line, publishes a file notice for the outline, and the finding clears", …)
      // POST { name: "Johnny" } → 200 { path: OUTLINE, hash }; outline on disk ends "- Johnny (guest, speaks)\n" inside ## Cast;
      // a subscriber (store.subscribe) saw { type: "file", path: OUTLINE }; GET script-check now has no speaker finding for JOHNNY
  it("POST cast-line is refused when the open gate is not the script gate (403), when the run is held (409), and with no name (400)", …)
      // 409: writeLock(root, "s02e01", "r1", process.pid)
});
```

Write each `…` body with the assertions the comment names.

- [ ] **Step 4: Run them to verify they fail**, then implement `scriptCheck` and the two routes.

`scriptCheck(ctx, store, episodeId, runId)`: `gateView` → if undefined or `stepId !== "script-gate"` return `{ findings: [] }`; read `<episodesDir>/<id>/script.md` and `outline.md` (an unreadable script → `[]`; an unreadable outline → `outlineCast = []`); `loadCastIndex` inside `try` (any error → `undefined`); `presets` = `ctx.show.audio?.["fxPresets"]` filtered to string values; return `scriptFindings(...)` with `parseCastSection(outline).entries.map((e) => e.name)`.

Routes in `app.ts`, beside the `files/*` POST, in the same style (`checkIds`, `readJsonBody`, `readLock`):
- `GET /api/shows/:show/episodes/:id/runs/:run/script-check` → `c.json(await scriptCheck(ctx, store, id, run))`.
- `POST /api/shows/:show/episodes/:id/runs/:run/cast-line`: body `name` must be a non-empty string (400); `gateView` must be open at `script-gate` (403, `"a cast line is added from the script gate only"`); lock not held (409, same wording as the file route); read the outline (404 when absent); `writeAtomically(abs, withCastLine(text, name))`; `hashFile`; `store.publishFile(id, run, rel, hash)`; answer `{ path: rel, hash, bytes }` as `FileWritten`. The outline's path is `path.join(ctx.showRoot, ctx.episodesDir, id, "outline.md")` with `rel` the show-relative form.

Run: `cd console && npm run typecheck && npx vitest run test/script-marks.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing page tests** in `console/test/client/gate-page.test.tsx`. The fetch stub there is keyed on url; add a mutable `findings: ScriptFinding[]` the `GET …/script-check` url answers with, and a `POST …/cast-line` stub that records its body and answers `{ path: "Episodes/s02e01/outline.md", hash: "c".repeat(64), bytes: 1 }`.

```ts
it("asks about an unknown speaker at the script gate, and 'Add' posts the name then refetches the check", async () => {
  findings = [{ kind: "speaker", tag: "JOHNNY", name: "Johnny", line: 12 }];
  mount(gateView());
  expect(await screen.findByText(/The script names \[JOHNNY\], who is not in the cast/)).toBeInTheDocument();
  findings = [];
  fireEvent.click(screen.getByRole("button", { name: "Add Johnny to this episode's cast" }));
  await waitFor(() => expect(castLinePosts).toEqual([{ name: "Johnny" }]));
  await waitFor(() => expect(screen.queryByText(/who is not in the cast/)).toBeNull());
});
it("names the presets for an unknown preset and offers only the editor", async () => {
  findings = [{ kind: "preset", preset: "BOMMS", tag: "OPHA", line: 3, presets: ["COMMS", "HALL"] }];
  mount(gateView());
  expect(await screen.findByText(/The script names preset BOMMS, which is not in audio\.fxPresets/)).toBeInTheDocument();
  expect(screen.getByText("Presets: COMMS, HALL")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  expect(screen.getByRole("link", { name: "It's a typo — open the editor" })).toHaveAttribute("href", EDIT_HREF);
});
it("refetches the check when the script is saved", async () => {
  findings = [{ kind: "speaker", tag: "JOHNNY", name: "Johnny", line: 12 }];
  mount(gateView());
  await screen.findByText(/\[JOHNNY\]/);
  findings = [];
  deliver(fileNotice(...SCRIPT_PATH, new hash...));   // the file's existing notice helper, or the equivalent for this test file
  await waitFor(() => expect(screen.queryByText(/\[JOHNNY\]/)).toBeNull());
});
it("asks once before approving with findings standing, and does not post when the answer is no", async () => {
  findings = [{ kind: "speaker", tag: "JOHNNY", name: "Johnny", line: 12 }];
  vi.spyOn(window, "confirm").mockReturnValue(false);
  mount(gateView());
  await screen.findByText(/\[JOHNNY\]/);
  fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
  expect(window.confirm).toHaveBeenCalledWith("The script still names 1 unknown speaker or preset. Approve anyway?");
  expect(gatePosts).toEqual([]);
});
it("asks nothing at a gate that is not the script gate", async () => {
  mount(gateView({ stepId: "outline-gate", artifacts: [...] }));
  // the check url is never fetched
});
```

Read the test file's existing stubs (`stubFetch`, `deliver`, the POST recorder for `/gate`) and reuse them; name the recorders as the file does.

- [ ] **Step 6: Run them to verify they fail**, then implement in `console/src/pages/Gate.tsx`:

- `const isScriptGate = gate.data?.stepId === "script-gate";` and `const check = useApi<ScriptCheck>(isScriptGate ? \`${base}/script-check\` : null);`.
- In the SSE effect, when a `file` message's `path` ends with `script.md` and `isScriptGate`, call `check.refetch()`.
- Between the artifacts and the notes box, when `isScriptGate && check.data !== null && check.data.findings.length > 0`, a `<section className="script-check" aria-label="Unknown names in the script">` with one `<div className="finding">` per finding: for a speaker, the sentence `The script names [TAG], who is not in the cast.` then a `btn btn-small` button "Add <Name> to this episode's cast" (disabled while `busy !== null`) and the editor link "It's a typo — open the editor" (`editHref(showKey, episodeId, runId, scriptArtifact.path)`, guarded by the same notes confirm the artifact's edit link uses); for a preset, `The script names preset <PRESET>, which is not in audio.fxPresets.`, a `quiet` line `Presets: <names joined by ", ">`, and the editor link alone.
- `async function addCastLine(name: string)`: `post(\`${base}/cast-line\`, { name })`, then `check.refetch()`; errors go to the page's `setError`.
- In `answer(approved)`: when `approved && (check.data?.findings.length ?? 0) > 0`, first `window.confirm(\`The script still names ${n} unknown speaker${n === 1 ? "" : "s"} or preset${n === 1 ? "" : "s"}. Approve anyway?\`)` — use exactly "1 unknown speaker or preset" for n = 1 and "N unknown speakers or presets" for n > 1; a `false` returns without posting.
- CSS: `.script-check` uses the `.editor-notice` look; `.finding` is a flex row that wraps with `gap: 0.5rem 0.8rem; align-items: baseline;`; `.finding + .finding { margin-top: 0.4rem; }`. No new colour.

Run: `cd console && npm run typecheck && npx vitest run`
Expected: PASS. Then the show-name grep from Global Constraints: no output.

- [ ] **Step 7: Commit**

```bash
git add console/shared/types.ts console/server/script-marks.ts console/server/app.ts console/src/pages/Gate.tsx console/src/console.css console/test/script-marks.test.ts console/test/client/gate-page.test.tsx
git commit -m "feat(console): the script-gate check — an unknown speaker tag asks 'add or typo' and an unknown preset names the table, before approval"
```

---

### After the branch merges — the show-side commit (controller, by hand; spec §5.5)

Not an SDD task: the show repository is on an episode branch Ryan is working, and these three edits are Dead Light's own.

- `showrunner.json`: add `audio.fxPresets` with the seven presets of Global Constraints.
- `prompts/tts-script.md`: the template's new item 3 with Dead Light names (`[OPHA over COMMS]`), the "three kinds" sentence, and the casting-rules sentence.
- `Canon/pipeline-artifacts.md`, `## Script dialogue attribution`: a subsection "Channel and room presets — `[NAME over PRESET]`" (dated 2026-12-26) stating §5.1 of the spec, the stacking order, and pointing at `audio.fxPresets`; the table of seven with their one-line meanings.
