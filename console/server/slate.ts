import path from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import type { ShowContext } from "./show.js";
import type { SlateRow } from "../shared/types.js";

/** The season slate, read for the Board and the New-episode picker (spec 2026-12-15).
 *
 *  **The console adapts to the slate; the slate never adapts to the console.** The parser is
 *  lenient by design: a table row it cannot read becomes one entry in `notes`, never an error,
 *  and a season file with no `## The slate` section — or a show with no season files at all —
 *  is an empty payload. Nothing here ever makes a format demand of `Canon/season-*.md`. */

const SEASON_FILE = /^season-(\d+)\.md$/;
const HEADING = /^#{1,6} /;
const SLATE_HEADING = /^## The slate\b/;
const TITLE_SPAN = /\*\*"([^"]+)"\*\*/;
/** Header and separator rows of a markdown table: `Ep`, `---`, `:---:` and kin. Ignored
 *  silently — they are the table's furniture, not an author's row the parser failed on. */
const TABLE_FURNITURE = /^(ep|:?-+:?)$/i;

export function parseSlate(markdown: string, season: number, fileLabel?: string): { rows: SlateRow[]; notes: string[] } {
  const rows: SlateRow[] = [];
  const notes: string[] = [];
  let inSlate = false;
  const lines = markdown.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    if (HEADING.test(line)) { inSlate = SLATE_HEADING.test(line); continue; }
    if (!inSlate || !line.trimStart().startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    // cells[0] is the empty string before the leading pipe; the episode number is cells[1].
    if (cells.length < 5) continue; // not a table row of this table's shape — not ours to judge
    const first = cells[1] ?? "";
    if (TABLE_FURNITURE.test(first)) continue;
    if (!/^\d+$/.test(first)) {
      notes.push(`couldn't read a row${fileLabel === undefined ? "" : ` in ${fileLabel}`} (line ${n + 1})`);
      continue;
    }
    const episode = Number(first);
    const status = (cells[2] ?? "").replace(/\*/g, "").trim();
    const concept = cells[3] ?? "";
    const title = TITLE_SPAN.exec(concept)?.[1] ?? "(untitled)";
    rows.push({
      id: `s${String(season).padStart(2, "0")}e${String(episode).padStart(2, "0")}`,
      title,
      status,
      concept,
      words: concept === "" ? 0 : concept.split(/\s+/).length,
    });
  }
  return { rows, notes };
}

/** Every slate row across `Canon/season-*.md` whose episode has not been created yet, sorted by
 *  id, with the parser's notes. A season directory that cannot be listed is an empty slate. */
export async function slateRows(ctx: ShowContext): Promise<{ rows: SlateRow[]; notes: string[] }> {
  const canonDir = path.join(ctx.showRoot, ctx.show.canonDir ?? "Canon");
  let names: string[];
  try { names = await readdir(canonDir); } catch { return { rows: [], notes: [] }; }
  const rows: SlateRow[] = [];
  const notes: string[] = [];
  for (const name of names) {
    const m = SEASON_FILE.exec(name);
    if (m === null) continue;
    let text: string;
    try {
      text = await readFile(path.join(canonDir, name), "utf8");
    } catch {
      // An unreadable season file (EISDIR, EACCES, deleted mid-scan) is one quiet note, never a
      // 500: the route's never-non-200 promise holds whatever the directory contains.
      notes.push(`couldn't read ${name}`);
      continue;
    }
    const parsed = parseSlate(text, Number(m[1]), name);
    notes.push(...parsed.notes);
    for (const row of parsed.rows) {
      const exists = await stat(path.join(ctx.showRoot, ctx.episodesDir, row.id)).then(() => true, () => false);
      if (!exists) rows.push(row);
    }
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { rows, notes };
}
