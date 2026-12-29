import { readFile } from "node:fs/promises";
import path from "node:path";
import { castKey, loadCastIndex, loadShowConfig, parseCastSection, slugName, voiceReady, type CastIndex, type OutlineCastEntry, type ShowConfig } from "@showrunner/engine";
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
 *  answers `speakers: []` and the presets and pause range are still served.
 *
 *  **The legend and the script-gate check read `showrunner.json` on every request** (spec §5.6,
 *  ruling R-09). The console loads the show config once at startup into `ctx.show` for everything
 *  else; `scriptMarks` and `scriptCheck` load it again through `currentShow`, so a preset added to
 *  `audio.fxPresets` reaches both without a console restart. A file that does not load falls back
 *  to the startup config, never to an error, and the answer's `notices` says so. */

const DEFAULT_PAUSE_RANGE: [number, number] = [0.2, 3.5];

/** The leading article `slugName` also drops; the rest of the name is kept, spaces included. */
const LEADING_THE = /^the\s+/i;

export function speakerTag(name: string): string {
  return name.trim().replace(LEADING_THE, "").trim().toUpperCase();
}

/** The show config as `showrunner.json` reads at this request (spec §5.6): the console loads it once
 *  at startup for everything else, but a preset added to `audio.fxPresets` must reach the legend and
 *  the check without a restart. A file that does not load — mid-edit, not JSON, refused by the
 *  loader — falls back to the startup config, never to an error.
 *
 *  **`notices` says which config answered** (spec §5.6). A clean load's notices are that load's
 *  `warnings`. A fallback's notices are the sentence "showrunner.json did not load, so this is the
 *  table from startup: <message>", followed by the startup config's own `warnings`, because the
 *  answer is built from the startup config and those warnings still describe it. */
async function currentShow(ctx: ShowContext): Promise<{ show: ShowConfig; notices: string[] }> {
  try {
    const show = await loadShowConfig(ctx.showRoot);
    return { show, notices: show.warnings ?? [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      show: ctx.show,
      notices: [`showrunner.json did not load, so this is the table from startup: ${message}`, ...(ctx.show.warnings ?? [])],
    };
  }
}

export async function scriptMarks(ctx: ShowContext): Promise<ScriptMarks> {
  const { show, notices } = await currentShow(ctx);
  const audio = show.audio ?? {};
  return {
    speakers: await speakers(ctx, show, audio),
    presets: presets(audio),
    pauseRange: pauseRange(audio),
    notices,
  };
}

/** The presets in `audio.fxPresets` order, each with its note from `audio.fxPresetNotes` as `about`
 *  (spec §5.2, §5.6). The notes table is read loosely: an older config object without the key, or a
 *  note that is not a non-empty string, leaves `about` absent rather than empty. A note for a name
 *  that `audio.fxPresets` does not define is ignored, because the legend lists the presets alone. */
function presets(audio: Record<string, unknown>): ScriptMarks["presets"] {
  const table = audio["fxPresets"];
  if (typeof table !== "object" || table === null) return [];
  const rawNotes = audio["fxPresetNotes"];
  const notes = typeof rawNotes === "object" && rawNotes !== null ? rawNotes as Record<string, unknown> : {};
  return Object.entries(table as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([name, chain]) => {
      const note = Object.hasOwn(notes, name) ? notes[name] : undefined;
      const about = typeof note === "string" && note !== "" ? note : undefined;
      return { name, chain, ...(about !== undefined ? { about } : {}) };
    });
}

function pauseRange(audio: Record<string, unknown>): [number, number] {
  const r = audio["authoredPauseRangeSeconds"];
  if (Array.isArray(r) && r.length === 2 && typeof r[0] === "number" && typeof r[1] === "number") return [r[0], r[1]];
  return [...DEFAULT_PAUSE_RANGE];
}

/** The whole speaker computation sits inside one try: the index is parsed but not shape-checked,
 *  so a malformed entry (a `null` in the cast map) can throw in `castKey` or `voiceReady` as well
 *  as in the load. Any throw is `[]`, so the route never answers non-200 for a readable show. */
async function speakers(ctx: ShowContext, show: ShowConfig, audio: Record<string, unknown>): Promise<ScriptMarks["speakers"]> {
  try {
    const index = await loadCastIndex(ctx.showRoot, show);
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

/** The script-gate check (spec 2026-12-26 §5.7): the speakers the script names that are not ready
 *  to be voiced, and the presets the script names that the show does not know, asked about at the
 *  open script gate rather than failing the run later at the manifest step. */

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
 *  A speaker is ready when the cast index resolves the tag (the same `castKey` the manifest step
 *  uses) to an entry that speaks and whose voice is LOCKED (`voiceReady`, the legend's own rule in
 *  spec §5.6). A tag that is not ready is a finding: `"no-entry"` when the index resolves nothing,
 *  named by the tag in title case, and `"no-voice"` when the index resolves an entry that does not
 *  speak or has no LOCKED voice, named by the entry's display name so that "Add" writes the name
 *  the index knows (ruling R-08, spec §5.7). A `"no-entry"` finding carries `suggest`, the name
 *  of the one index entry whose slugged name ends with the tag's slug, and no `suggest` when zero
 *  or several entries do (spec §5.7, 2026-12-28).
 *
 *  **Either finding is silenced by an outline `## Cast` line tagged `speaks` that names the same
 *  character:** the line and the tag slug the same (`slugName`), or both resolve through `castKey`
 *  to the same index entry, so `- Pim (recurring, speaks)` silences `[DOCK HAND PIM]` when the index
 *  files Dock Hand Pim under `pim`. That section is what the downstream cast guard reads, and a
 *  `speaks` line makes the guard stop for the voice, which is the designed route. An outline line
 *  without `speaks` silences nothing, because the guard then demands no voice and the run would
 *  still fail at tts-script.
 *
 *  **A `"no-voice"` finding takes the outline's own spelling when an outline line (any tags)
 *  resolves through `castKey` to the same entry** — `Pim` for `- Pim (recurring)` — so that Add,
 *  which matches outline lines by slug, rewrites that line instead of appending a second name for
 *  one seat (spec §5.7, follow-ups fix wave F1). A preset is known when some `audio.fxPresets` key
 *  equals it ignoring case. One speaker finding and one preset finding at most per mark, speaker
 *  first. */
export function scriptFindings(script: string, index: CastIndex | undefined, outlineCast: OutlineCastEntry[], presets: Record<string, string>): ScriptFinding[] {
  if (index === undefined) return [];
  // Each outline line with its slug and the index key it resolves to, worked out once per call.
  const outline = outlineCast.map((e) => ({ name: e.name, slug: slugName(e.name), key: castKey(index, e.name), speaks: e.tags.includes("speaks") }));
  const table = Object.keys(presets);
  const findings: ScriptFinding[] = [];
  for (const mark of scriptTags(script)) {
    const key = castKey(index, mark.tag);
    const entry = key === undefined ? undefined : index.cast[key];
    const tagSlug = slugName(mark.tag);
    const declared = outline.some((o) => o.speaks && (o.slug === tagSlug || (key !== undefined && o.key === key)));
    if (!declared) {
      if (entry === undefined) {
        // The one entry whose name ends with the tag's words ("Dock Hand Pim" for `[PIM]`) is
        // offered as `suggest`; none, or more than one, leaves the key off (spec §5.7, 2026-12-28).
        const ending = "-" + tagSlug;
        const matches = Object.values(index.cast).filter((e) => typeof e.name === "string" && slugName(e.name).endsWith(ending));
        findings.push({ kind: "speaker", why: "no-entry", tag: mark.tag, name: tagToName(mark.tag), line: mark.line,
          ...(matches.length === 1 ? { suggest: matches[0]!.name } : {}) });
      } else if (!(entry.speaks === true && voiceReady(entry))) {
        const listed = outline.find((o) => o.key === key);
        findings.push({ kind: "speaker", why: "no-voice", tag: mark.tag, name: listed?.name ?? entry.name, line: mark.line });
      }
    }
    if (mark.preset !== undefined && !table.some((k) => k.toLowerCase() === mark.preset!.toLowerCase())) {
      findings.push({ kind: "preset", preset: mark.preset, tag: mark.tag, line: mark.line, presets: table });
    }
  }
  return findings;
}

/** Declares `name` a speaker in the outline's `## Cast` (spec §5.7) and returns the new text.
 *  When no line of the section names it (by slugName), appends `- <name> (guest, speaks)`,
 *  creating the section at the end of the outline when absent. When a line already names it
 *  without `speaks` (`- Harbor (location)`), writes `, speaks` inside that line's parentheses
 *  rather than adding a second line. A line that already carries `speaks` is left alone, so a
 *  second call with the same name returns the outline unchanged. */
export function withCastLine(outline: string, name: string): string {
  const slug = slugName(name);
  const lines = outline.split("\n");
  const heading = lines.findIndex((l) => /^## Cast\b/.test(l));
  const entry = `- ${name.trim()} (guest, speaks)`;
  if (heading === -1) return `${outline.replace(/\n*$/, "\n")}\n## Cast\n${entry}\n`;
  // The section runs to the next heading of any level (as `parseCastSection` reads it) or EOF.
  let end = lines.findIndex((l, i) => i > heading && /^#{1,6} /.test(l));
  if (end === -1) end = lines.length;
  for (let i = heading + 1; i < end; i++) {
    // Each line is parsed alone as a one-line section, so the match is `parseCastSection`'s own.
    const listed = parseCastSection(`## Cast\n${lines[i]!}`).entries[0];
    if (listed === undefined || slugName(listed.name) !== slug) continue;
    if (listed.tags.includes("speaks")) return outline;
    const line = lines[i]!;
    const close = line.lastIndexOf(")");
    lines[i] = `${line.slice(0, close)}, speaks${line.slice(close)}`;
    return lines.join("\n");
  }
  // The new line goes after the section's last non-blank line, so the blank line before the next heading stays.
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
 *  entry can throw inside `castKey`, and that throw is caught here as well. The cast index and the
 *  preset table both come from the config as `showrunner.json` reads at this request (`currentShow`,
 *  spec §5.6), and the answer carries that read's `notices`. Every early return, the last catch
 *  included, answers `notices: []`. */
export async function scriptCheck(ctx: ShowContext, store: RunStore, episodeId: string, runId: string): Promise<ScriptCheck> {
  const gate = await gateView(ctx, store, episodeId, runId);
  if (gate === undefined || gate.stepId !== "script-gate") return { findings: [], notices: [] };
  const dir = path.join(ctx.showRoot, ctx.episodesDir, episodeId);
  let script: string;
  try { script = await readFile(path.join(dir, "script.md"), "utf8"); } catch { return { findings: [], notices: [] }; }
  let outlineCast: OutlineCastEntry[] = [];
  try { outlineCast = parseCastSection(await readFile(path.join(dir, "outline.md"), "utf8")).entries; } catch { /* no outline cast */ }
  let index: CastIndex | undefined;
  const { show, notices } = await currentShow(ctx);
  try { index = await loadCastIndex(ctx.showRoot, show); } catch { index = undefined; }
  const table = show.audio?.["fxPresets"];
  const presets: Record<string, string> = {};
  if (typeof table === "object" && table !== null) {
    for (const [k, v] of Object.entries(table as Record<string, unknown>)) if (typeof v === "string") presets[k] = v;
  }
  try { return { findings: scriptFindings(script, index, outlineCast, presets), notices }; } catch { return { findings: [], notices: [] }; }
}
