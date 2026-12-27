import { readFile } from "node:fs/promises";
import path from "node:path";
import { castKey, loadCastIndex, parseCastSection, slugName, voiceReady, type CastIndex } from "@showrunner/engine";
import { gateView } from "./gates.js";
import type { RunStore } from "./runs.js";
import type { ShowContext } from "./show.js";
import type { ScriptCheck, ScriptFinding, ScriptMarks } from "../shared/types.js";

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

/** The script-gate check (spec 2026-12-26 §5.7): the speakers and presets the script names that the
 *  show does not know, asked about at the open script gate rather than failing the run later at the
 *  manifest step. */

const MARK = /^\[([^\]]+)\]/;
/** ` over ` between the tag and the preset, or a trailing ` over` with nothing after it: the
 *  second is an over mark that names no preset (`[VALE over]`), reported as a preset finding
 *  rather than as a speaker called "VALE over". */
const OVER = /\s+over(?:\s+|$)/i;
const NOT_A_SPEAKER = /^(BEAT|PAUSE\b.*)$/i;

/** The marks a script carries: one per paragraph that opens with a bracket tag that is not BEAT or PAUSE. */
export function scriptTags(script: string): { tag: string; preset?: string; line: number }[] {
  const out: { tag: string; preset?: string; line: number }[] = [];
  const lines = script.split("\n");
  let paragraphStart = true;
  lines.forEach((text, i) => {
    if (text.trim() === "") { paragraphStart = true; return; }
    if (!paragraphStart) return;
    paragraphStart = false;
    const m = MARK.exec(text.trimStart());
    if (!m || m[1] === undefined) return;
    const inside = m[1].trim();
    if (NOT_A_SPEAKER.test(inside)) return;
    const [tag, preset] = inside.split(OVER, 2).map((part) => part.trim());
    if (tag === undefined || tag === "") return;
    // An over mark with no preset keeps `preset: ""`, so the check can name it; no over is no preset.
    out.push(preset === undefined ? { tag, line: i + 1 } : { tag, preset, line: i + 1 });
  });
  return out;
}

/** **An index that cannot be read (`undefined`) answers no findings at all** (spec §5.7), neither
 *  speakers nor presets: treating it as knowing nobody would flag every recurring character, and
 *  `refs-ready` stops the run on the bad index anyway.
 *
 *  A speaker is known when the cast index resolves the tag (the same `castKey` the manifest step
 *  uses) or the outline's `## Cast` lists it: that section is what the downstream cast guard reads,
 *  so a name added there from this gate is declared for the episode and must stop being asked
 *  about. A preset is known when some `audio.fxPresets` key equals it ignoring case. One speaker
 *  finding and one preset finding at most per mark, speaker first. */
export function scriptFindings(script: string, index: CastIndex | undefined, outlineCast: string[], presets: Record<string, string>): ScriptFinding[] {
  if (index === undefined) return [];
  const outlineSlugs = new Set(outlineCast.map(slugName));
  const table = Object.keys(presets);
  const findings: ScriptFinding[] = [];
  for (const mark of scriptTags(script)) {
    const known = castKey(index, mark.tag) !== undefined || outlineSlugs.has(slugName(mark.tag));
    if (!known) findings.push({ kind: "speaker", tag: mark.tag, name: tagToName(mark.tag), line: mark.line });
    if (mark.preset !== undefined && !table.some((k) => k.toLowerCase() === mark.preset!.toLowerCase())) {
      findings.push({ kind: "preset", preset: mark.preset, tag: mark.tag, line: mark.line, presets: table });
    }
  }
  return findings;
}

/** Appends `- <name> (guest, speaks)` to the outline's `## Cast` (created at the end when absent). Returns the new text. Idempotent on an already-listed name (by slugName). */
export function withCastLine(outline: string, name: string): string {
  const slug = slugName(name);
  if (parseCastSection(outline).entries.some((e) => slugName(e.name) === slug)) return outline;
  const entry = `- ${name.trim()} (guest, speaks)`;
  const lines = outline.split("\n");
  const heading = lines.findIndex((l) => /^## Cast\b/.test(l));
  if (heading === -1) return `${outline.replace(/\n*$/, "\n")}\n## Cast\n${entry}\n`;
  // The section runs to the next heading of any level (as `parseCastSection` reads it) or EOF;
  // the line goes after its last non-blank line, so the blank line before the next heading stays.
  let end = lines.findIndex((l, i) => i > heading && /^#{1,6} /.test(l));
  if (end === -1) end = lines.length;
  let last = end - 1;
  while (last > heading && lines[last]!.trim() === "") last--;
  lines.splice(last + 1, 0, entry);
  return lines.join("\n");
}

/** `[DOCK HAND PIM]` → "Dock Hand Pim". */
export function tagToName(tag: string): string {
  return tag.trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

/** Empty unless the run's open gate is the script gate. An unreadable script is no findings, an
 *  unreadable outline is no outline cast, and a cast index that is absent, unreadable or malformed
 *  is no findings at all (spec §5.7): the index is parsed but not shape-checked, so a malformed
 *  entry can throw inside `castKey`, and that throw is caught here as well. */
export async function scriptCheck(ctx: ShowContext, store: RunStore, episodeId: string, runId: string): Promise<ScriptCheck> {
  const gate = await gateView(ctx, store, episodeId, runId);
  if (gate === undefined || gate.stepId !== "script-gate") return { findings: [] };
  const dir = path.join(ctx.showRoot, ctx.episodesDir, episodeId);
  let script: string;
  try { script = await readFile(path.join(dir, "script.md"), "utf8"); } catch { return { findings: [] }; }
  let outlineCast: string[] = [];
  try { outlineCast = parseCastSection(await readFile(path.join(dir, "outline.md"), "utf8")).entries.map((e) => e.name); } catch { /* no outline cast */ }
  let index: CastIndex | undefined;
  try { index = await loadCastIndex(ctx.showRoot, ctx.show); } catch { index = undefined; }
  const table = ctx.show.audio?.["fxPresets"];
  const presets: Record<string, string> = {};
  if (typeof table === "object" && table !== null) {
    for (const [k, v] of Object.entries(table as Record<string, unknown>)) if (typeof v === "string") presets[k] = v;
  }
  try { return { findings: scriptFindings(script, index, outlineCast, presets) }; } catch { return { findings: [] }; }
}
