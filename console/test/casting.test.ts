import { describe, it, expect, afterEach, vi } from "vitest";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createApp } from "../server/app.js";
import { extractAuditionLines } from "../server/casting.js";
import { SHOW_KEY_FIXTURE, appWith, makeShow, writeIn } from "./helpers.js";

/** The casting routes over the fixture show. The ElevenLabs transport is a fake handed to
 *  `createApp` as `deps.fetch`, so no test reaches the network; the key is a stub that is not a
 *  real credential and is set in-process only. */

const FAKE_KEY = "test-key-not-real";
const base = `http://local/api/shows/${SHOW_KEY_FIXTURE}/casting`;

afterEach(() => { vi.unstubAllEnvs(); });

async function castingShow(fake?: typeof fetch) {
  const root = await makeShow();
  await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: {
    "dock-hand-pim": { name: "Dock Hand Pim", voice: { ref: "r", ref_text: "t", direction: "d", status: "LOCKED" } },
  } }));
  await writeIn(root, "Episodes/s02e01/outline.md",
    "# Outline\n\n## Cast\n- Dock Hand Pim (speaks)\n- Mara Venn (speaks, recurring)\n- The Gull (silent)\n\n## Beats\n- nothing (speaks)\n");
  await writeIn(root, "Episodes/s02e02/outline.md", "## Cast\n- Mara Venn (speaks)\n- Old Tobias (speaks)\n");
  const w = await appWith(root);
  const app = createApp(w.shows, w.stores, fake !== undefined ? { fetch: fake } : {});
  return { root, app };
}

describe("casting needs", () => {
  it("lists only unfiled speakers, once each, at their earliest episode", async () => {
    const { app } = await castingShow();
    const res = await app.request(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needs: [
      { slug: "mara-venn", name: "Mara Venn", episodeId: "s02e01", tags: ["speaks", "recurring"] },
      { slug: "old-tobias", name: "Old Tobias", episodeId: "s02e02", tags: ["speaks"] },
    ] });
  });
});

describe("casting search", () => {
  it("pins the language, caps page_size, trims rows, and keeps the key in the header", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", FAKE_KEY);
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    const fake = (async (input: unknown, init?: RequestInit) => {
      calls.push({ url: new URL(String(input)), headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify({ voices: [
        { voice_id: "v1", public_owner_id: "o1", name: "Ada", description: "warm", labels: { a: "b" }, preview_url: "http://p", extra: "dropped" },
        { voice_id: "v2" },
      ] }), { status: 200 });
    }) as typeof fetch;
    const { app } = await castingShow(fake);
    const res = await app.request(`${base}/search?q=warm&gender=female&age=old&accent=irish&language=fr&page_size=500`);
    expect(res.status).toBe(200);
    const body = await res.json() as { voices: unknown[] };
    expect(body.voices).toEqual([
      { voice_id: "v1", public_owner_id: "o1", name: "Ada", description: "warm", labels: { a: "b" }, preview_url: "http://p" },
      { voice_id: "v2", public_owner_id: null, name: null, description: null, labels: null, preview_url: null },
    ]);
    const call = calls[0]!;
    expect(call.url.origin + call.url.pathname).toBe("https://api.elevenlabs.io/v1/shared-voices");
    expect(call.url.searchParams.get("language")).toBe("en");
    expect(call.url.searchParams.get("search")).toBe("warm");
    expect(call.url.searchParams.get("accent")).toBe("irish");
    expect(Number(call.url.searchParams.get("page_size"))).toBeLessThanOrEqual(30);
    expect(call.headers["xi-api-key"]).toBe(FAKE_KEY);
    expect(JSON.stringify(body)).not.toContain(FAKE_KEY);
  });

  it("answers 503 when the key is unset, without calling upstream", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    const fake = vi.fn();
    const { app } = await castingShow(fake as unknown as typeof fetch);
    const res = await app.request(`${base}/search?q=x`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ELEVENLABS_API_KEY is not set in the console's environment" });
    expect(fake).not.toHaveBeenCalled();
  });

  it("answers 502 naming the upstream status and never the key", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", FAKE_KEY);
    const fake = (async () => new Response("denied " + FAKE_KEY, { status: 401 })) as typeof fetch;
    const { app } = await castingShow(fake);
    const res = await app.request(`${base}/search?q=x`);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain("401");
    expect(text).not.toContain(FAKE_KEY);
  });
});

describe("casting fences", () => {
  it("refuses a bad slug on shortlist and takes with 400", async () => {
    const { app, root } = await castingShow();
    const body = JSON.stringify({ voices: [{ voice_id: "v" }] });
    for (const slug of ["..%2F", "the%2Fslug", "Upper", "..%2F..%2Fetc"]) {
      const p = await app.request(`${base}/${slug}/shortlist`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      expect(p.status, slug).toBe(400);
      const g = await app.request(`${base}/${slug}/takes`);
      expect(g.status, slug).toBe(400);
    }
    await expect(readFile(path.join(root, "Production", "casting", "shortlist.json"), "utf8")).rejects.toThrow();
  });

  it("refuses a traversing or non-audio take file with 400, and a missing one with 404", async () => {
    const { app } = await castingShow();
    for (const f of ["..%2F..%2Fx.wav", "a%2Fb.wav", "notes.txt", "..%2Fshortlist.json"]) {
      const res = await app.request(`${base}/mara-venn/takes/${f}`);
      expect(res.status, f).toBe(400);
    }
    expect((await app.request(`${base}/mara-venn/takes/missing.wav`)).status).toBe(404);
  });
});

describe("casting shortlist and takes", () => {
  it("writes the shortlist file audition.py reads, and validates the body", async () => {
    const { app, root } = await castingShow();
    const post = (b: unknown) => app.request(`${base}/mara-venn/shortlist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    expect((await post({ voices: "x" })).status).toBe(400);
    expect((await post({ voices: [{ name: "no id" }] })).status).toBe(400);
    const voices = [{ voice_id: "v1", name: "Ada" }, { voice_id: "v2" }];
    expect((await post({ voices })).status).toBe(200);
    const written = JSON.parse(await readFile(path.join(root, "Production/casting/mara-venn/shortlist.json"), "utf8")) as { written_at: string; voices: unknown };
    expect(written.voices).toEqual(voices);
    expect(Number.isNaN(Date.parse(written.written_at))).toBe(false);
  });

  it("lists takes with voice ids and the log, and streams one", async () => {
    const { app, root } = await castingShow();
    const dir = "Production/casting/mara-venn";
    await writeIn(root, `${dir}/abc123-take1.wav`, "RIFFfake");
    await writeIn(root, `${dir}/odd.mp3`, "mp3");
    await writeIn(root, `${dir}/shortlist.json`, "{}");
    const none = await app.request(`${base}/mara-venn/takes`);
    expect((await none.json() as { log: unknown }).log).toBeNull();
    await writeIn(root, `${dir}/audition-log.json`, JSON.stringify({ n: 1 }));
    const res = await app.request(`${base}/mara-venn/takes`);
    const body = await res.json() as { takes: { file: string; voice_id: string | null }[]; log: unknown };
    expect(body.takes).toEqual([{ file: "abc123-take1.wav", voice_id: "abc123" }, { file: "odd.mp3", voice_id: null }]);
    expect(body.log).toEqual({ n: 1 });
    const audio = await app.request(`${base}/mara-venn/takes/abc123-take1.wav`);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/wav");
    expect(await audio.text()).toBe("RIFFfake");
  });

  it("reads the saved shortlist back on the takes route, and answers null for a malformed file", async () => {
    const { app, root } = await castingShow();
    const voices = [{ voice_id: "v1", name: "Ada" }];
    const post = await app.request(`${base}/mara-venn/shortlist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voices }) });
    expect(post.status).toBe(200);
    const back = await (await app.request(`${base}/mara-venn/takes`)).json() as { shortlist: { written_at: string; voices: unknown } | null };
    expect(back.shortlist?.voices).toEqual(voices);
    expect(Number.isNaN(Date.parse(back.shortlist?.written_at ?? ""))).toBe(false);
    await writeIn(root, "Production/casting/mara-venn/shortlist.json", "{not json");
    const bad = await (await app.request(`${base}/mara-venn/takes`)).json() as { shortlist: unknown };
    expect(bad.shortlist).toBeNull();
  });

  it("answers an empty list for a character with no casting directory", async () => {
    const { app } = await castingShow();
    const res = await app.request(`${base}/old-tobias/takes`);
    expect(await res.json()).toEqual({ takes: [], log: null, shortlist: null });
  });
});

describe("extractAuditionLines", () => {
  it("returns the n longest quoted spans, in script order, from paragraphs naming the speaker", () => {
    const script = [
      `"Short one," said Fenn.`,
      `"This is much the longest line Fenn says in the whole script today," said Fenn.`,
      `Fenn tapped the slate. "A middling line of dialogue, long enough."`,
      `"A twenty-char-ish line," said Fenn.`,
    ].join("\n\n");
    expect(extractAuditionLines(script, "Fenn", 3)).toEqual([
      "This is much the longest line Fenn says in the whole script today,",
      "A middling line of dialogue, long enough.",
      "A twenty-char-ish line,",
    ]);
  });

  it("reads curly quotes", () => {
    expect(extractAuditionLines("\u201cNot much,\u201d said Fenn.", "Fenn", 3)).toEqual(["Not much,"]);
  });

  it("a name that only appears inside quotes does not attribute the paragraph", () => {
    expect(extractAuditionLines(`"Fenn is late," said Sarn.`, "Fenn", 3)).toEqual([]);
  });

  it("a name absent from the script returns no lines", () => {
    expect(extractAuditionLines(`"Hello there," said Sarn.`, "Fenn", 3)).toEqual([]);
  });
});
