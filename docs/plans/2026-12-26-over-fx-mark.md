# The `over` mark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A script paragraph tagged `[NAME over PRESET]` keeps NAME's voice and runs its quoted words through a named ffmpeg filter preset, and the script editor shows a quick reference of the marks with the show's real cast tags and real preset names.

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

### After the branch merges — the show-side commit (controller, by hand; spec §5.5)

Not an SDD task: the show repository is on an episode branch Ryan is working, and these three edits are Dead Light's own.

- `showrunner.json`: add `audio.fxPresets` with the seven presets of Global Constraints.
- `prompts/tts-script.md`: the template's new item 3 with Dead Light names (`[OPHA over COMMS]`), the "three kinds" sentence, and the casting-rules sentence.
- `Canon/pipeline-artifacts.md`, `## Script dialogue attribution`: a subsection "Channel and room presets — `[NAME over PRESET]`" (dated 2026-12-26) stating §5.1 of the spec, the stacking order, and pointing at `audio.fxPresets`; the table of seven with their one-line meanings.
