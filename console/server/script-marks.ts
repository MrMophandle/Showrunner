import { castKey, loadCastIndex, voiceReady, type CastIndex } from "@showrunner/engine";
import type { ShowContext } from "./show.js";
import type { ScriptMarks } from "../shared/types.js";

/** What the script editor's marks legend is built from (spec 2026-12-26 §5.6): the cast tags a
 *  `[TAG]` or `[TAG over PRESET]` mark may name, the show's fx presets, and the authored-pause
 *  range a `[PAUSE n]` mark must sit inside.
 *
 *  **A tag is the cast entry's display name, with a leading "The " dropped, in caps** — "The
 *  Warden" is `WARDEN`, "Dock Hand Pim" is `DOCK HAND PIM`. That is the name the attribution law
 *  and the tts-script agent match on, and `slugName` drops the same article, so `[WARDEN]` and
 *  `[THE WARDEN]` resolve to the same entry. Only entries that speak and have a LOCKED voice are
 *  listed, and the narrator never is: an untagged line is the narrator's.
 *
 *  **Every failure is an empty list, never an error.** The legend is a convenience; the editor
 *  must open whether or not the cast index exists or parses, so a missing or unreadable index
 *  answers `speakers: []` and the presets and pause range are still served. */

const DEFAULT_PAUSE_RANGE: [number, number] = [0.2, 3.5];

/** The leading article `slugName` also drops; the rest of the name is kept, spaces included. */
const LEADING_THE = /^the\s+/i;

export function speakerTag(name: string): string {
  return name.trim().replace(LEADING_THE, "").trim().toUpperCase();
}

export async function scriptMarks(ctx: ShowContext): Promise<ScriptMarks> {
  const audio = ctx.show.audio ?? {};
  return {
    speakers: await speakers(ctx, audio),
    presets: presets(audio),
    pauseRange: pauseRange(audio),
  };
}

function presets(audio: Record<string, unknown>): ScriptMarks["presets"] {
  const table = audio["fxPresets"];
  if (typeof table !== "object" || table === null) return [];
  return Object.entries(table as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([name, chain]) => ({ name, chain }));
}

function pauseRange(audio: Record<string, unknown>): [number, number] {
  const r = audio["authoredPauseRangeSeconds"];
  if (Array.isArray(r) && r.length === 2 && typeof r[0] === "number" && typeof r[1] === "number") return [r[0], r[1]];
  return [...DEFAULT_PAUSE_RANGE];
}

/** The whole speaker computation sits inside one try: the index is parsed but not shape-checked,
 *  so a malformed entry (a `null` in the cast map) can throw in `castKey` or `voiceReady` as well
 *  as in the load. Any throw is `[]`, so the route never answers non-200 for a readable show. */
async function speakers(ctx: ShowContext, audio: Record<string, unknown>): Promise<ScriptMarks["speakers"]> {
  try {
    const index = await loadCastIndex(ctx.showRoot, ctx.show);
    return index === undefined ? [] : orderedSpeakers(index, audio);
  } catch {
    return [];
  }
}

function orderedSpeakers(index: CastIndex, audio: Record<string, unknown>): ScriptMarks["speakers"] {
  const cast = index.cast;
  const narratorKey = typeof audio["narratorSpeakerKey"] === "string" ? audio["narratorSpeakerKey"] : "narrator";
  const eligible = (key: string): boolean => {
    const entry = cast[key];
    return entry !== undefined && key !== narratorKey && entry.speaks === true && voiceReady(entry) && typeof entry.name === "string";
  };

  const out: ScriptMarks["speakers"] = [];
  const listed = new Set<string>();
  const mainCast = Array.isArray(audio["mainCast"]) ? audio["mainCast"].filter((n): n is string => typeof n === "string") : [];
  for (const name of mainCast) {
    const key = castKey(index, name);
    if (key === undefined || listed.has(key) || !eligible(key)) continue;
    listed.add(key);
    out.push({ tag: speakerTag(cast[key]!.name), name: cast[key]!.name, main: true });
  }
  const rest = Object.keys(cast)
    .filter((key) => !listed.has(key) && eligible(key))
    .map((key) => ({ tag: speakerTag(cast[key]!.name), name: cast[key]!.name, main: false }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
  return [...out, ...rest];
}
