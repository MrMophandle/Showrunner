import { describe, it, expect } from "vitest";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { SHOW_KEY_FIXTURE, appWith, makeShow, seedRun, writeIn, writeLock, type SeedEvent } from "./helpers.js";
import { createApp, type ShowVars } from "../server/app.js";
import { scriptFindings, scriptTags, tagToName, withCastLine } from "../server/script-marks.js";
import type { FileWritten, ScriptCheck, ScriptMarks, SseMessage } from "../shared/types.js";
import type { CastIndex } from "@showrunner/engine";

/** The script-marks route (spec 2026-12-26 §5.6): what the script editor's marks legend is built
 *  from — the cast tags a `[TAG]` may name, the show's fx presets, and the authored-pause range.
 *  The legend is a convenience, so a show whose cast index is missing or unreadable still answers
 *  200 with an empty speaker list. */

const base = `http://local/api/shows/${SHOW_KEY_FIXTURE}/script-marks`;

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
  fxPresetNotes: { COMMS: "a radio link, ship to ship or ship to dock" },
};

/** The `showrunner.json` the fixtures write. It carries the shared `AUDIO` table; `marksShowWithRoot`
 *  and a test that rewrites the file after the console started spread this and override `audio`
 *  with their own. */
const CONFIG = (root: string) => ({
  showName: "Harbor Light", showSlug: "HarborLight", promptsDir: "prompts",
  models: { medium: "m", large: "l", writer: "w" }, airMap: {}, output: { nasRoot: path.join(root, "nas") },
  audio: AUDIO,
});

async function marksShow(opts: { cast?: unknown; audio?: Record<string, unknown>; rawIndex?: string; noIndex?: boolean } = {}) {
  return (await marksShowWithRoot(opts)).app;
}
/** `marksShow`, also returning the show root, for a test that edits the show after the console started. */
async function marksShowWithRoot(opts: { cast?: unknown; audio?: Record<string, unknown>; rawIndex?: string; noIndex?: boolean } = {}) {
  const root = await makeShow();
  if (opts.audio !== undefined) {
    await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: opts.audio }));
  }
  if (opts.rawIndex !== undefined) await writeIn(root, "Canon/cast.json", opts.rawIndex);
  else if (opts.cast !== undefined) await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: opts.cast }));
  if (opts.noIndex) await rm(path.join(root, "Canon/cast.json"));
  const w = await appWith(root);
  return { app: createApp(w.shows, w.stores, {}), root };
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
    // HALL has no note, so HALL carries no `about` key at all (spec §5.6) and `toEqual` stays exact.
    expect(body.presets).toEqual([
      { name: "COMMS", chain: "highpass=f=400,lowpass=f=3000", about: "a radio link, ship to ship or ship to dock" },
      { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" },
    ]);
    expect("about" in body.presets[1]!).toBe(false);
    expect(body.pauseRange).toEqual([0.2, 3.5]);
  });
  it("answers no `about` for an older config without audio.fxPresetNotes, and ignores a note for a preset the table does not define", async () => {
    const { fxPresetNotes: _notes, ...older } = AUDIO;
    expect((await marks(await marksShow({ cast: CAST, audio: older }))).presets).toEqual([
      { name: "COMMS", chain: "highpass=f=400,lowpass=f=3000" },
      { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" },
    ]);
    const stray = { ...AUDIO, fxPresetNotes: { DOCK: "a dockside speaker", HALL: "a big empty volume" } };
    expect((await marks(await marksShow({ cast: CAST, audio: stray }))).presets).toEqual([
      { name: "COMMS", chain: "highpass=f=400,lowpass=f=3000" },
      { name: "HALL", chain: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000", about: "a big empty volume" },
    ]);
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
  it("answers an empty speaker list, still 200, when the cast map carries a malformed entry", async () => {
    const body = await marks(await marksShow({ cast: { ...CAST, broken: null }, audio: AUDIO }));
    expect(body.speakers).toEqual([]);
    expect(body.presets.map((p) => p.name)).toEqual(["COMMS", "HALL"]);
    expect(body.pauseRange).toEqual([0.2, 3.5]);
  });
  it("defaults pauseRange to [0.2, 3.5] and presets to [] when the config has no audio block", async () => {
    const body = await marks(await marksShow({ cast: CAST }));
    expect(body.pauseRange).toEqual([0.2, 3.5]);
    expect(body.presets).toEqual([]);
    expect(body.speakers.map((s) => s.tag)).toEqual(["DOCK HAND PIM", "VALE", "WARDEN"]);   // no main cast: all by tag
  });
});

describe("the config is read on every request", () => {
  // Spec §5.6: the legend reads `showrunner.json` per request, so a preset added to the table
  // reaches it without a console restart; a file that does not load falls back to the startup config.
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
});

describe("scriptTags", () => {
  it("reads a plain tag, an over tag and the line, and ignores BEAT and PAUSE", () => {
    const script = '## SCENE ONE\n\n[VALE] "Late again."\n\nHe waited. [BEAT] Nothing.\n\n[PAUSE 2.0]\n\n[Dock Hand Pim over comms] "Tide is turning."\n';
    expect(scriptTags(script)).toEqual([{ tag: "VALE", line: 3 }, { tag: "Dock Hand Pim", preset: "comms", line: 9 }]);
  });
  it("reads an over with no preset as the bare tag and an empty preset, never as a speaker named 'VALE over'", () => {
    expect(scriptTags('[VALE over ] "x"\n')).toEqual([{ tag: "VALE", preset: "", line: 1 }]);
    expect(scriptTags('[VALE over] "x"\n')).toEqual([{ tag: "VALE", preset: "", line: 1 }]);
    expect(scriptTags('[VALE OVER] "x"\n')).toEqual([{ tag: "VALE", preset: "", line: 1 }]);
  });
  it("does not read 'over' inside a name as the over mark", () => {
    expect(scriptTags('[ROVER] "x"\n')).toEqual([{ tag: "ROVER", line: 1 }]);
    expect(scriptTags('[OVERSEER] "x"\n')).toEqual([{ tag: "OVERSEER", line: 1 }]);
  });
  it("reads no mark from a paragraph whose first character is not a bracket, even when its first line carries one", () => {
    // Reviewer's Minor 9 (2026-12-26) was considered and ruled: a paragraph opens a mark only when
    // it begins with `[`; any bracket at a paragraph start is a tag and is tested against the index.
    expect(scriptTags("He said [BEAT] nothing.\n")).toEqual([]);
    expect(scriptTags('He turned. [VALE] "x"\n')).toEqual([]);
  });
});
describe("scriptFindings", () => {
  const index = { version: 1, cast: {
    narrator: { name: "Narrator", kind: "voice", speaks: true, voice: locked },
    vale: { name: "Vale", kind: "human", speaks: true, voice: locked },
    "the-warden": { name: "The Warden", kind: "human", speaks: true, voice: locked },
  } };
  const presets = { COMMS: "highpass=f=400,lowpass=f=3000", HALL: "aecho=0.8" };
  it("flags a tag that resolves to nobody, with its title-cased name", () => {
    expect(scriptFindings('[JOHNNY] "Hey."\n', index, [], presets)).toEqual([{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 1 }]);
  });
  it("resolves tags the way the index does: THE WARDEN, WARDEN and vale are all known", () => {
    expect(scriptFindings('[THE WARDEN] "a"\n\n[WARDEN] "b"\n\n[vale] "c"\n', index, [], presets)).toEqual([]);
  });
  const VOICELESS = {
    harbor: { name: "Harbor", kind: "place", speaks: false },
    maeve: { name: "Maeve", kind: "human", speaks: true, voice: { ...locked, status: "candidate" } },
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
  it("still suggests when another entry has no name", () => {
    const withBroken = { version: 1, cast: { ...index.cast,
      "dock-hand-pim": { name: "Dock Hand Pim", kind: "human", speaks: true, voice: locked },
      broken: { kind: "human", speaks: true } } } as unknown as CastIndex;
    expect(scriptFindings('[PIM] "a"\n', withBroken, [], presets)).toEqual([
      { kind: "speaker", why: "no-entry", tag: "PIM", name: "Pim", line: 1, suggest: "Dock Hand Pim" },
    ]);
  });
  it("a no-voice finding carries no suggest, even when another entry's name ends with the tag", () => {
    const withPims = { version: 1, cast: { ...indexWithVoiceless.cast, "old-harbor": { name: "Old Harbor", kind: "place", speaks: false } } };
    const [f] = scriptFindings('[HARBOR] "a"\n', withPims, [], presets);
    expect(f).toEqual({ kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 });
    expect(f).not.toHaveProperty("suggest");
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
  // The index files Dock Hand Pim under `pim` (the migration's key, `castKey`'s third step), with
  // no voice: `castKey(pimIndex, "PIM")` and `castKey(pimIndex, "Dock Hand Pim")` are both `pim`.
  const pimIndex = { version: 1, cast: { ...index.cast, pim: { name: "Dock Hand Pim", kind: "human", speaks: true } } };
  it("names a no-voice finding after the outline line that resolves to the same entry", () => {
    expect(scriptFindings('[PIM] "a"\n', pimIndex, [{ name: "Pim", tags: ["recurring"] }], presets))
      .toEqual([{ kind: "speaker", why: "no-voice", tag: "PIM", name: "Pim", line: 1 }]);
  });
  it("names a no-voice finding after the index entry when no outline line resolves to it", () => {
    expect(scriptFindings('[PIM] "a"\n', pimIndex, [], presets))
      .toEqual([{ kind: "speaker", why: "no-voice", tag: "PIM", name: "Dock Hand Pim", line: 1 }]);
  });
  it("is silenced by a speaks line that resolves through the index to the same entry", () => {
    expect(scriptFindings('[PIM] "a"\n', pimIndex, [{ name: "Pim", tags: ["recurring", "speaks"] }], presets)).toEqual([]);
    expect(scriptFindings('[DOCK HAND PIM] "a"\n', pimIndex, [{ name: "Pim", tags: ["recurring", "speaks"] }], presets)).toEqual([]);
  });
  it("flags an unknown preset case-insensitively and names the table", () => {
    expect(scriptFindings('[VALE over BOMMS] "x"\n\n[VALE over comms] "y"\n', index, [], presets))
      .toEqual([{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 1, presets: ["COMMS", "HALL"] }]);
  });
  it("flags both halves of one mark when both are unknown", () => {
    expect(scriptFindings('[JOHNNY over BOMMS] "x"\n', index, [], presets).map((f) => f.kind)).toEqual(["speaker", "preset"]);
  });
  it("answers no findings at all when the cast index cannot be read", () => {
    // Spec §5.7: an unreadable index is no findings, not "the index knows nobody" — which would flag
    // every recurring LOCKED character. `refs-ready` stops the run on the bad index anyway.
    expect(scriptFindings('[VALE] "x"\n\n[JOHNNY over BOMMS] "y"\n', undefined, [], presets)).toEqual([]);
  });
  it("reports an over with no preset as a preset finding listing the table, and never as a speaker", () => {
    expect(scriptFindings('[VALE over ] "x"\n\n[VALE over] "y"\n', index, [], presets)).toEqual([
      { kind: "preset", preset: "", tag: "VALE", line: 1, presets: ["COMMS", "HALL"] },
      { kind: "preset", preset: "", tag: "VALE", line: 3, presets: ["COMMS", "HALL"] },
    ]);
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
  it("writes speaks into an existing line that lacks it, and leaves a line that has it alone", () => {
    const outline = "# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location)\n\n## Beats\n- one\n";
    expect(withCastLine(outline, "Harbor")).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location, speaks)\n\n## Beats\n- one\n");
    expect(withCastLine(outline, "Vale")).toBe(outline);
    expect(withCastLine(outline, "HARBOR")).toBe(withCastLine(outline, "Harbor"));
  });
  it("creates the section at the end when the outline has none", () => {
    expect(withCastLine("# Outline\n\n## Beats\n- one\n", "Johnny")).toBe("# Outline\n\n## Beats\n- one\n\n## Cast\n- Johnny (guest, speaks)\n");
  });
  it("writes speaks into the outline's own line for a name the index files under another key", () => {
    expect(withCastLine("# Ep\n\n## Cast\n- Pim (recurring)\n", "Pim")).toBe("# Ep\n\n## Cast\n- Pim (recurring, speaks)\n");
  });
});
describe("tagToName", () => {
  it("title-cases each word", () => { expect(tagToName("DOCK HAND PIM")).toBe("Dock Hand Pim"); expect(tagToName("johnny")).toBe("Johnny"); });
});

describe("GET /script-check and POST /cast-line", () => {
  const SCRIPT = "Episodes/s02e01/script.md";
  const OUTLINE = "Episodes/s02e01/outline.md";
  const STARTED: SeedEvent = { kind: "run_started", payload: { pipeline: "episode", episodeId: "s02e01" } };
  const gateOpen = (stepId: string): SeedEvent => ({ stepId, kind: "gate_opened", payload: { attempt: 1, message: `Approve ${stepId}.` } });
  async function atScriptGate(script: string, opts: { outline?: string; events?: SeedEvent[]; rawIndex?: string; noIndex?: boolean } = {}) {
    const root = await makeShow();
    await writeIn(root, "Canon/cast.json", opts.rawIndex ?? JSON.stringify({ version: 1, cast: CAST }));
    if (opts.noIndex) await rm(path.join(root, "Canon/cast.json"));
    await writeIn(root, "showrunner.json", JSON.stringify(CONFIG(root)));
    await writeIn(root, SCRIPT, script);
    await writeIn(root, OUTLINE, opts.outline ?? "# Outline\n\n## Cast\n- Vale (lead, speaks)\n");
    await seedRun(root, "s02e01", "r1", opts.events ?? [STARTED, gateOpen("script-gate")]);
    const w = await appWith(root);
    return { root, app: createApp(w.shows, w.stores, {}), store: w.stores.get(SHOW_KEY_FIXTURE)! };
  }
  const check = `http://local/api/shows/${SHOW_KEY_FIXTURE}/episodes/s02e01/runs/r1/script-check`;
  const castLine = `http://local/api/shows/${SHOW_KEY_FIXTURE}/episodes/s02e01/runs/r1/cast-line`;
  async function findings(app: Hono<ShowVars>): Promise<ScriptCheck["findings"]> {
    const res = await app.request(check);
    expect(res.status).toBe(200);
    return (await res.json() as ScriptCheck).findings;
  }
  async function checked(app: Hono<ShowVars>): Promise<ScriptCheck> {
    const res = await app.request(check);
    expect(res.status).toBe(200);
    return await res.json() as ScriptCheck;
  }
  const postName = (app: Hono<ShowVars>, body: unknown) =>
    app.request(castLine, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("lists the script's unknown speakers and presets at the script gate", async () => {
    const { app } = await atScriptGate('[JOHNNY] "Hey guys!"\n\n[VALE over BOMMS] "x"\n');
    expect(await findings(app)).toEqual([
      { kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 1 },
      { kind: "preset", preset: "BOMMS", tag: "VALE", line: 3, presets: ["COMMS", "HALL"] },
    ]);
  });
  it("answers no findings at all when the cast index cannot be read: not JSON, deleted, or carrying a malformed entry", async () => {
    const script = '[VALE] "x"\n\n[JOHNNY over BOMMS] "y"\n';
    expect(await findings((await atScriptGate(script, { rawIndex: "not json" })).app)).toEqual([]);
    expect(await findings((await atScriptGate(script, { noIndex: true })).app)).toEqual([]);
    const malformed = JSON.stringify({ version: 1, cast: { ...CAST, broken: null } });
    expect(await findings((await atScriptGate(script, { rawIndex: malformed })).app)).toEqual([]);
  });
  it("flags a tag that resolves to a voiceless entry, and Add writes speaks into its existing outline line", async () => {
    const { root, app } = await atScriptGate('[HARBOR] "The tide is in."\n\n[WARDEN] "Late."\n', { outline: "# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location)\n" });
    expect(await findings(app)).toEqual([{ kind: "speaker", why: "no-voice", tag: "HARBOR", name: "Harbor", line: 1 }]);
    expect((await postName(app, { name: "Harbor" })).status).toBe(200);
    expect(await readFile(path.join(root, OUTLINE), "utf8")).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Harbor (location, speaks)\n");
    expect(await findings(app)).toEqual([]);
  });
  it("GET /script-check knows a preset added to showrunner.json after the console started", async () => {
    const { root, app } = await atScriptGate('[VALE over SUIT] "x"\n');
    expect((await findings(app)).map((f) => f.kind)).toEqual(["preset"]);
    await writeIn(root, "showrunner.json", JSON.stringify({ ...CONFIG(root), audio: { ...AUDIO, fxPresets: { ...AUDIO.fxPresets, SUIT: "highpass=f=500" } } }));
    expect(await findings(app)).toEqual([]);
  });
  it("answers notices: [] when showrunner.json loads, and names a showrunner.json that did not load", async () => {
    const { root, app } = await atScriptGate('[VALE] "x"\n');
    expect((await checked(app)).notices).toEqual([]);
    await writeIn(root, "showrunner.json", "not json");
    expect((await checked(app)).notices[0]).toMatch(/^showrunner\.json did not load, so this is the table from startup: /);
  });
  it("answers { findings: [], notices: [] } when the open gate is not the script gate, even while showrunner.json does not load", async () => {
    const { root, app } = await atScriptGate('[JOHNNY] "Hey guys!"\n', { events: [STARTED, gateOpen("casting-gate")] });
    expect(await checked(app)).toEqual({ findings: [], notices: [] });
    await writeIn(root, "showrunner.json", "not json");
    expect(await checked(app)).toEqual({ findings: [], notices: [] });
  });
  it("answers an empty list when the open gate is not the script gate", async () => {
    const { app } = await atScriptGate('[JOHNNY] "Hey guys!"\n', { events: [STARTED, gateOpen("outline-gate")] });
    expect(await findings(app)).toEqual([]);
  });
  it("answers an empty list when no gate is open", async () => {
    const { app } = await atScriptGate('[JOHNNY] "Hey guys!"\n', { events: [STARTED] });
    expect(await findings(app)).toEqual([]);
  });
  it("POST cast-line appends the line, publishes a file notice for the outline, and the finding clears", async () => {
    const { root, app, store } = await atScriptGate('[JOHNNY] "Hey guys!"\n');
    const seen: SseMessage[] = [];
    const unsubscribe = store.subscribe((m) => { seen.push(m); });
    const res = await postName(app, { name: "Johnny" });
    unsubscribe();
    expect(res.status).toBe(200);
    const written = await res.json() as FileWritten;
    expect(written.path).toBe(OUTLINE);
    expect(written.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(path.join(root, OUTLINE), "utf8")).toBe("# Outline\n\n## Cast\n- Vale (lead, speaks)\n- Johnny (guest, speaks)\n");
    expect(seen).toContainEqual(expect.objectContaining({ type: "file", path: OUTLINE, hash: written.hash }));
    expect((await findings(app)).filter((f) => f.kind === "speaker" && f.tag === "JOHNNY")).toEqual([]);
  });
  it("POST cast-line is refused when the open gate is not the script gate (403), when the run is held (409), and with no name (400)", async () => {
    const elsewhere = await atScriptGate('[JOHNNY] "Hey guys!"\n', { events: [STARTED, gateOpen("outline-gate")] });
    const refused = await postName(elsewhere.app, { name: "Johnny" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "a cast line is added from the script gate only" });

    const held = await atScriptGate('[JOHNNY] "Hey guys!"\n');
    await writeLock(held.root, "s02e01", "r1", process.pid);
    expect((await postName(held.app, { name: "Johnny" })).status).toBe(409);
    expect(await readFile(path.join(held.root, OUTLINE), "utf8")).not.toContain("Johnny");

    expect((await postName(held.app, {})).status).toBe(400);
    expect((await postName(held.app, { name: "  " })).status).toBe(400);
    expect((await postName(held.app, { name: "Johnny\n## Beats" })).status).toBe(400);
  });
  it("POST cast-line answers 404 when the episode has no outline", async () => {
    const { root, app } = await atScriptGate('[JOHNNY] "Hey guys!"\n');
    await rm(path.join(root, OUTLINE));
    expect((await postName(app, { name: "Johnny" })).status).toBe(404);
  });
});
