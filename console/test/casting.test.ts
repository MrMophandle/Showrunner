import { describe, it, expect, afterEach, vi } from "vitest";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createApp } from "../server/app.js";
import { extractAuditionLines, slugFiled } from "../server/casting.js";
import { FAKE_AUDITION, SHOW_KEY_FIXTURE, appWith, makeShow, waitFor, writeIn } from "./helpers.js";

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

const lockedVoice = { ref: "r", ref_text: "t", direction: "d", status: "LOCKED" };

async function slugShow(cast?: Record<string, unknown>) {
  const root = await makeShow();
  if (cast !== undefined) await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast }));
  const w = await appWith(root);
  const ctx = w.shows.get(SHOW_KEY_FIXTURE);
  if (ctx === undefined) throw new Error("fixture show missing");
  return { root, ctx, w };
}

describe("slugFiled", () => {
  it("is true for a LOCKED seat under the exact slug", async () => {
    const { ctx } = await slugShow({ "dock-hand-pim": { name: "Dock Hand Pim", voice: lockedVoice } });
    expect(await slugFiled(ctx, "dock-hand-pim")).toBe(true);
  });
  it("is true for a LOCKED seat under the the- prefix", async () => {
    const { ctx } = await slugShow({ "the-warden": { name: "The Warden", voice: lockedVoice } });
    expect(await slugFiled(ctx, "warden")).toBe(true);
  });
  it("is true for a LOCKED seat found by its name's slug", async () => {
    const { ctx } = await slugShow({ pim: { name: "Dock Hand Pim", voice: lockedVoice } });
    expect(await slugFiled(ctx, "dock-hand-pim")).toBe(true);
  });
  it("is false for a seat that is not LOCKED", async () => {
    const { ctx } = await slugShow({ pim: { name: "Pim", voice: { ...lockedVoice, status: "CANDIDATE" } } });
    expect(await slugFiled(ctx, "pim")).toBe(false);
  });
  it("is false for a slug with no entry and for a show with no index", async () => {
    const withIndex = await slugShow({ pim: { name: "Pim", voice: lockedVoice } });
    expect(await slugFiled(withIndex.ctx, "nobody")).toBe(false);
    const bare = await slugShow();
    expect(await slugFiled(bare.ctx, "pim")).toBe(false);
  });
});

describe("casting takes route", () => {
  it("carries filed", async () => {
    const { app } = await castingShow();
    const yes = await (await app.request(`${base}/dock-hand-pim/takes`)).json() as { filed: boolean };
    const no = await (await app.request(`${base}/mara-venn/takes`)).json() as { filed: boolean };
    expect(yes.filed).toBe(true);
    expect(no.filed).toBe(false);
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
    expect(await res.json()).toEqual({ takes: [], log: null, shortlist: null, jobs: [], lines: { source: "none", lines: [] }, filed: false });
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

describe("audition jobs", () => {
  const SCRIPT = [
    `"Short one," said Fenn.`,
    `"This is the longest line Fenn says in the script," said Fenn.`,
    `"A middle-length line here," said Fenn.`,
  ].join("\n\n");

  interface TakesBody {
    takes: { file: string; voice_id: string | null }[];
    jobs: { kind: string; state: string; voice_id: string; error?: string }[];
    lines: { source: string; lines: string[] };
  }

  async function auditionShow() {
    const root = await makeShow();
    await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: {} }));
    await writeIn(root, "Episodes/s02e04/outline.md", "## Cast\n- Fenn (guest, speaks)\n- Ward Tech (guest, speaks)\n");
    await writeIn(root, "Episodes/s02e04/script.md", SCRIPT);
    const w = await appWith(root);
    const app = createApp(w.shows, w.stores, { auditionCommand: ["node", FAKE_AUDITION] });
    return { root, app };
  }
  type App = Awaited<ReturnType<typeof auditionShow>>["app"];
  const postAudition = (app: App, slug: string, body: unknown) =>
    app.request(`${base}/${slug}/auditions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const takesOf = async (app: App, slug: string): Promise<TakesBody> =>
    await (await app.request(`${base}/${slug}/takes`)).json() as TakesBody;

  it("an audition click renders takes and lands the job at done", async () => {
    const { root, app } = await auditionShow();
    const res = await postAudition(app, "fenn", { voice: { voice_id: "Abc123", public_owner_id: "o1", name: "Alice" } });
    expect(res.status).toBe(202);
    const first = await res.json() as { job: { state: string } };
    expect(["queued", "running"]).toContain(first.job.state);
    await waitFor(async () => (await takesOf(app, "fenn")).jobs.some((j) => j.state === "done"), 15000);
    const body = await takesOf(app, "fenn");
    expect(body.takes).toEqual([{ file: "Abc123-take1.wav", voice_id: "Abc123" }]);
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0]).toMatchObject({ kind: "render", voice_id: "Abc123", state: "done" });
    const shortlist = JSON.parse(await readFile(path.join(root, "Production/casting/fenn/shortlist.json"), "utf8")) as { voices: unknown };
    expect(shortlist.voices).toEqual([{ voice_id: "Abc123", public_owner_id: "o1", name: "Alice" }]);
    const argv = (await readFile(path.join(root, "Production/casting/fenn/fake-audition-argv.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(argv).toEqual([{ subcommand: "render", args: { character: "fenn", voice: "Abc123", episode: "s02e04", "show-root": root } }]);
  });

  it("pasted lines travel as --text", async () => {
    const { root, app } = await auditionShow();
    expect((await postAudition(app, "ward-tech", { voice: { voice_id: "Xyz9" }, lines: "This is the defended shape." })).status).toBe(202);
    try {
      await waitFor(async () => (await takesOf(app, "ward-tech")).jobs.some((j) => j.state === "done"), 15000);
    } catch (err) {
      const read = async (f: string) => await readFile(path.join(root, "Production/casting/ward-tech", f), "utf8").catch((e: NodeJS.ErrnoException) => `<<${e.code}>>`);
      console.error("PASTED-DIAG job:", await read("jobs/Xyz9.render.json"));
      console.error("PASTED-DIAG argv:", await read("fake-audition-argv.jsonl"));
      console.error("PASTED-DIAG out:", await read("audition.out"));
      console.error("PASTED-DIAG takes:", JSON.stringify(await takesOf(app, "ward-tech")));
      throw err;
    }
    const argv = JSON.parse((await readFile(path.join(root, "Production/casting/ward-tech/fake-audition-argv.jsonl"), "utf8")).trim()) as { args: Record<string, string> };
    expect(argv.args["text"]).toBe(path.join(root, "Production/casting/ward-tech/lines.txt"));
    expect(await readFile(path.join(root, "Production/casting/ward-tech/lines.txt"), "utf8")).toBe("This is the defended shape.");
  });

  it("a failed render reports the stderr tail and stays re-clickable", async () => {
    vi.stubEnv("FAKE_AUDITION_MODE", "fail");
    const { app } = await auditionShow();
    expect((await postAudition(app, "fenn", { voice: { voice_id: "Abc123" } })).status).toBe(202);
    await waitFor(async () => (await takesOf(app, "fenn")).jobs.some((j) => j.state === "failed"), 15000);
    const failed = await takesOf(app, "fenn");
    expect(failed.jobs[0]!.error).toContain("boom");
    vi.unstubAllEnvs();
    expect((await postAudition(app, "fenn", { voice: { voice_id: "Abc123" } })).status).toBe(202);
  });

  it("a second click while the voice renders is refused", async () => {
    const { root, app } = await auditionShow();
    await writeIn(root, "Production/casting/fenn/jobs/Abc123.render.json", JSON.stringify(
      { kind: "render", state: "running", voice_id: "Abc123", console_pid: process.pid, pid: process.pid, started_at: "2026-12-18T00:00:00Z" }));
    expect((await postAudition(app, "fenn", { voice: { voice_id: "Abc123" } })).status).toBe(409);
  });

  it("a running job from a dead console reads as failed", async () => {
    const { root, app } = await auditionShow();
    await writeIn(root, "Production/casting/fenn/jobs/Abc123.render.json", JSON.stringify(
      { kind: "render", state: "running", voice_id: "Abc123", console_pid: process.pid + 1, pid: 4206649, started_at: "2026-12-18T00:00:00Z" }));
    const body = await takesOf(app, "fenn");
    expect(body.jobs[0]).toMatchObject({ state: "failed" });
    expect(body.jobs[0]!.error).toContain("console restarted");
  });

  it("a character not awaiting a voice is refused", async () => {
    const { app } = await auditionShow();
    expect((await postAudition(app, "nobody-here", { voice: { voice_id: "Abc123" } })).status).toBe(409);
  });

  it("a bad voice id is refused before any path or argv", async () => {
    const { root, app } = await auditionShow();
    expect((await postAudition(app, "fenn", { voice: { voice_id: "../x" } })).status).toBe(400);
    await expect(readFile(path.join(root, "Production/casting/fenn/shortlist.json"), "utf8")).rejects.toThrow();
  });

  it("an audition is refused while a cast is live", async () => {
    const { root, app } = await auditionShow();
    await writeIn(root, "Production/casting/fenn/jobs/Other9.file.json", JSON.stringify(
      { kind: "file", state: "running", voice_id: "Other9", console_pid: process.pid, pid: process.pid, started_at: "2026-12-18T00:00:00Z" }));
    expect((await postAudition(app, "fenn", { voice: { voice_id: "Abc123" } })).status).toBe(409);
  });

  it("two simultaneous clicks on one voice bill once", async () => {
    const { root, app } = await auditionShow();
    const [a, b] = await Promise.all([
      postAudition(app, "fenn", { voice: { voice_id: "Abc123" } }),
      postAudition(app, "fenn", { voice: { voice_id: "Abc123" } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    await waitFor(async () => (await takesOf(app, "fenn")).jobs.some((j) => j.state === "done"), 15000);
    const argv = (await readFile(path.join(root, "Production/casting/fenn/fake-audition-argv.jsonl"), "utf8")).trim().split("\n");
    expect(argv).toHaveLength(1);
  });

  it("the takes answer carries the script lines", async () => {
    const { app } = await auditionShow();
    const fenn = await takesOf(app, "fenn");
    expect(fenn.lines).toEqual({ source: "script", lines: [
      "Short one,",
      "This is the longest line Fenn says in the script,",
      "A middle-length line here,",
    ] });
    const ward = await takesOf(app, "ward-tech");
    expect(ward.lines).toEqual({ source: "none", lines: [] });
  });

  it("pasted lines come back as their own source once lines.txt exists", async () => {
    const { root, app } = await auditionShow();
    await writeIn(root, "Production/casting/ward-tech/lines.txt", "Scan the band, please.\nHold still a moment.\n");
    const ward = await takesOf(app, "ward-tech");
    expect(ward.lines).toEqual({ source: "pasted", lines: ["Scan the band, please.", "Hold still a moment."] });
  });
});

describe("the cast click", () => {
  async function castShow() {
    const root = await makeShow();
    await writeIn(root, "Canon/cast.json", JSON.stringify({ version: 1, cast: {} }));
    await writeIn(root, "Episodes/s02e04/outline.md", "## Cast\n- Fenn (guest, speaks)\n");
    await writeIn(root, "Episodes/s02e04/script.md", `"A line," said Fenn.`);
    const w = await appWith(root);
    const app = createApp(w.shows, w.stores, { auditionCommand: ["node", FAKE_AUDITION] });
    return { root, app };
  }
  type App = Awaited<ReturnType<typeof castShow>>["app"];
  const postCast = (app: App, slug: string, body: unknown) =>
    app.request(`${base}/${slug}/cast`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const jobsOf = async (app: App, slug: string) =>
    (await (await app.request(`${base}/${slug}/takes`)).json() as { jobs: { kind: string; state: string; voice_id: string }[] }).jobs;

  it("casting spawns audition.py file with the direction and lands at done", async () => {
    const { root, app } = await castShow();
    const res = await postCast(app, "fenn", { voice_id: "Abc123", direction: "clipped and terse, unhurried" });
    expect(res.status).toBe(202);
    await waitFor(async () => (await jobsOf(app, "fenn")).some((j) => j.kind === "file" && j.state === "done"), 15000);
    const argv = JSON.parse((await readFile(path.join(root, "Production/casting/fenn/fake-audition-argv.jsonl"), "utf8")).trim()) as { subcommand: string; args: Record<string, string> };
    expect(argv).toEqual({ subcommand: "file", args: {
      character: "fenn", voice: "Abc123", direction: "clipped and terse, unhurried",
      episode: "s02e04", "show-root": root,
    } });
  });

  it("an empty direction is refused", async () => {
    const { app } = await castShow();
    const res = await postCast(app, "fenn", { voice_id: "Abc123", direction: "  " });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("a delivery direction is required to cast");
  });

  it("casting is refused while a render is live", async () => {
    const { root, app } = await castShow();
    await writeIn(root, "Production/casting/fenn/jobs/Other9.render.json", JSON.stringify(
      { kind: "render", state: "running", voice_id: "Other9", console_pid: process.pid, pid: process.pid, started_at: "2026-12-18T00:00:00Z" }));
    expect((await postCast(app, "fenn", { voice_id: "Abc123", direction: "d" })).status).toBe(409);
  });

  it("casting a character who is not awaiting a voice is refused", async () => {
    const { app } = await castShow();
    expect((await postCast(app, "nobody-here", { voice_id: "Abc123", direction: "d" })).status).toBe(409);
  });
});
