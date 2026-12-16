import { describe, it, expect } from "vitest";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseSlate } from "../server/slate.js";
import { SHOW_KEY_FIXTURE, appWith, makeShow, writeIn } from "./helpers.js";
import { createApp } from "../server/app.js";

/** The slate route and its parser, over synthetic harbor-lights slate files. The governing
 *  principle (spec 2026-12-15): the console adapts to the slate — a row the parser cannot read
 *  becomes a note, never an error, and a missing section or file is an empty payload. */

const base = `http://local/api/shows/${SHOW_KEY_FIXTURE}/slate`;

const GOOD_ROW_4 = `| 4 | **DRAFT** | **"The Parts We Don't Use"** — The crew takes the pilot to a clinic on the far quay and learns what the fog took. | Pim | the organ | the clock |`;
const GOOD_ROW_6 = `| 6 | **RULED** | **"Still Warm"** — The first full run of the new method, and the week it pays. | Mara | the route | movement one |`;

function slateDoc(rows: string[]): string {
  return [
    "# Season 2 — Harbor Lights slate",
    "",
    "## Season laws",
    "",
    "- Nobody wakes the lighthouse. **Ruled.**",
    "",
    "## The slate",
    "",
    "| Ep | Status | Job of the episode | Character focus | World element planted | Arc notch |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
    "## Open questions",
    "",
    "- none",
    "",
  ].join("\n");
}

describe("parseSlate", () => {
  it("parses a well-formed row into id, title, status, concept, words", () => {
    const { rows, notes } = parseSlate(slateDoc([GOOD_ROW_4]), 2);
    expect(notes).toEqual([]);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.id).toBe("s02e04");
    expect(row.title).toBe("The Parts We Don't Use");
    expect(row.status).toBe("DRAFT");
    expect(row.concept.startsWith(`**"The Parts We Don't Use"**`)).toBe(true);
    expect(row.words).toBeGreaterThan(5);
  });

  it("serves the readable rows and notes the unreadable ones", () => {
    const doc = slateDoc([
      GOOD_ROW_4,
      `| x | **DRAFT** | **"Broken"** — A row whose episode number is not a number. | A | B | C |`,
      "garbage line with no pipes at all",
      GOOD_ROW_6,
    ]);
    const { rows, notes } = parseSlate(doc, 2);
    expect(rows.map((r) => r.id)).toEqual(["s02e04", "s02e06"]);
    expect(notes).toHaveLength(1); // the pipe-less line is not a table row at all — ignored silently
  });

  it("a row with no bold-quoted span gets (untitled), never a skip", () => {
    const doc = slateDoc([`| 7 | **DRAFT** | An episode whose job cell forgot its title span. | A | B | C |`]);
    const { rows, notes } = parseSlate(doc, 2);
    expect(notes).toEqual([]);
    expect(rows[0]!.id).toBe("s02e07");
    expect(rows[0]!.title).toBe("(untitled)");
  });

  it("no '## The slate' heading -> {rows: [], notes: []}", () => {
    const { rows, notes } = parseSlate("# A season file\n\n## Laws\n\n- none\n", 2);
    expect(rows).toEqual([]);
    expect(notes).toEqual([]);
  });
});

describe("GET /slate", () => {
  async function slateShow(files: Record<string, string>, episodeDirs: string[] = []) {
    const root = await makeShow();
    for (const [rel, content] of Object.entries(files)) await writeIn(root, rel, content);
    for (const id of episodeDirs) await mkdir(path.join(root, "Episodes", id), { recursive: true });
    const w = await appWith(root);
    return { root, app: createApp(w.shows, w.stores, {}) };
  }

  it("filters rows that already have an episode directory", async () => {
    const { app } = await slateShow(
      { "Canon/season-2.md": slateDoc([GOOD_ROW_4, `| 5 | **DRAFT** | **"The Long Odds"** — The season's first hard event on the water. | Tam | the price | the question |`]) },
      ["s02e05"],
    );
    const res = await app.request(base);
    expect(res.status).toBe(200);
    const body = await res.json() as { rows: { id: string }[]; notes: string[] };
    expect(body.rows.map((r) => r.id)).toEqual(["s02e04"]);
  });

  it("answers 200 {rows: [], notes: []} when no season file has a slate section", async () => {
    // The fixture show seeds a `Canon/season-2.md` with prose and no `## The slate` heading, so
    // this pins both the sectionless file and the nothing-to-offer payload at the route level.
    const { app } = await slateShow({});
    const res = await app.request(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rows: [], notes: [] });
  });

  it("a season file that cannot be read becomes a note, never a 500", async () => {
    // `Canon/season-4.md` as a directory: readFile rejects with EISDIR. The route must still
    // serve the readable files and answer 200 (final review 2026-12-15, Important 1). Season 4
    // because the fixture show already seeds a `Canon/season-2.md` of its own (helpers.ts:61).
    const { root, app } = await slateShow({ "Canon/season-3.md": slateDoc([GOOD_ROW_4]) });
    await mkdir(path.join(root, "Canon", "season-4.md"), { recursive: true });
    const res = await app.request(base);
    expect(res.status).toBe(200);
    const body = await res.json() as { rows: { id: string }[]; notes: string[] };
    expect(body.rows.map((r) => r.id)).toEqual(["s03e04"]);
    expect(body.notes).toEqual(["couldn't read season-4.md"]);
  });

  it("merges rows from several season files, sorted by id", async () => {
    const { app } = await slateShow({
      "Canon/season-3.md": slateDoc([`| 1 | **DRAFT** | **"A New Quay"** — The harbor reopens after the winter and the crew takes stock. | All | the quay | opening |`]),
      "Canon/season-2.md": slateDoc([GOOD_ROW_6]),
    });
    const res = await app.request(base);
    const body = await res.json() as { rows: { id: string; title: string }[] };
    expect(body.rows.map((r) => r.id)).toEqual(["s02e06", "s03e01"]);
  });
});
