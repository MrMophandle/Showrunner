import { describe, it, expect } from "vitest";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { SHOW_KEY_FIXTURE, appWith, makeShow, writeIn } from "./helpers.js";
import { createApp, type ShowVars } from "../server/app.js";
import type { ScriptMarks } from "../shared/types.js";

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
