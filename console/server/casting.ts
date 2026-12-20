import path from "node:path";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { closeSync, createReadStream, openSync } from "node:fs";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import {
  castKey, listEpisodeIds, loadCastIndex, parseCastSection, slugName, voiceReady,
} from "@showrunner/engine";
import type { ShowContext } from "./show.js";

/** The casting routes' logic: which speakers still need a voice, the ElevenLabs shared-voice
 *  search proxy, the shortlist file `scripts/audition.py render` reads, and the audition takes.
 *
 *  **Two fences.** A slug names a directory under `<Production>/casting/`, so it must match
 *  `SLUG_RE` before it reaches a path; a take's file name must be a bare `.wav`/`.mp3` basename.
 *  Both refuse with a `CastingRefusal`, which the route answers as 400.
 *
 *  **The key.** `ELEVENLABS_API_KEY` is read from the console's own environment on each search,
 *  sent only as the `xi-api-key` request header, and never placed in a response body, an error
 *  message or a log line. The search language is pinned from `audio.castingLanguage` and the
 *  client has no way to override it. */

export class CastingRefusal extends Error {
  constructor(readonly status: 400 | 404 | 409 | 502 | 503, message: string) { super(message); }
}

export const SLUG_RE = /^[a-z0-9-]+$/;
const SEARCH_URL = "https://api.elevenlabs.io/v1/shared-voices";
const MAX_PAGE_SIZE = 30;

export interface CastingNeed { slug: string; name: string; episodeId: string; tags: string[] }

export function checkSlug(slug: string): string {
  if (!SLUG_RE.test(slug)) throw new CastingRefusal(400, "slug must match /^[a-z0-9-]+$/");
  return slug;
}

function castingDir(ctx: ShowContext, slug: string): string {
  return path.join(ctx.showRoot, ctx.productionDir, "casting", checkSlug(slug));
}

/** Every outline speaker whose cast-index entry is missing or not `voiceReady`, once each, at the
 *  earliest episode that names them. */
// Deliberate divergence from the engine's `missingRefs`: a LOCKED cloned seat whose reference WAV is missing on disk parks the pipeline but does not appear on this page.
export async function castingNeeds(ctx: ShowContext): Promise<CastingNeed[]> {
  const index = await loadCastIndex(ctx.showRoot, ctx.show);
  const ids = (await listEpisodeIds(ctx.showRoot, ctx.show)).slice().sort();
  const seen = new Set<string>();
  const needs: CastingNeed[] = [];
  for (const episodeId of ids) {
    let outline: string;
    try { outline = await readFile(path.join(ctx.showRoot, ctx.episodesDir, episodeId, "outline.md"), "utf8"); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    for (const entry of parseCastSection(outline).entries) {
      if (!entry.tags.includes("speaks")) continue;
      const slug = slugName(entry.name);
      if (seen.has(slug)) continue;
      const key = index === undefined ? undefined : castKey(index, entry.name);
      const filed = key === undefined || index === undefined ? undefined : index.cast[key];
      if (filed !== undefined && voiceReady(filed)) continue;
      seen.add(slug);
      needs.push({ slug, name: entry.name, episodeId, tags: entry.tags });
    }
  }
  return needs;
}

/** Whether `slug` names a seat whose voice is filed and `voiceReady`. Only the server can read the
 *  cast index, so the takes route answers this for the page rather than the page inferring it from
 *  a slug's absence in the needs list. Starts from a slug, so it reaches an entry the way `castKey`
 *  reaches one from a name: the exact key, the `the-` prefixed key, then any entry whose name
 *  slugs to `slug`. No index, or no entry reached, is `false`. */
export async function slugFiled(ctx: ShowContext, slug: string): Promise<boolean> {
  const index = await loadCastIndex(ctx.showRoot, ctx.show);
  if (index === undefined) return false;
  const entry = index.cast[slug] ?? index.cast["the-" + slug]
    ?? Object.values(index.cast).find((e) => slugName(e.name) === slug);
  return entry !== undefined && voiceReady(entry);
}

/** A port of `scripts/audition.py:extract_lines`, kept semantically identical so the lines this
 *  page shows are the lines `audition.py render` will synthesise: quoted spans (straight or curly)
 *  from the paragraphs where `displayName` appears as a whole word outside the quotes; the `n`
 *  longest, kept in script order. */
export function extractAuditionLines(script: string, displayName: string, n: number): string[] {
  const quoted = /"([^"\n]+)"|“([^”\n]+)”/g;
  const name = new RegExp(`(?<!\\w)${displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`);
  const found: string[] = [];
  for (const para of script.split(/\n\s*\n/)) {
    const spans = [...para.matchAll(quoted)].map((m) => (m[1] ?? m[2] ?? "").trim());
    if (spans.length > 0 && name.test(para.replace(quoted, " "))) found.push(...spans);
  }
  const keep = found.map((_, k) => k).sort((a, b) => found[b]!.length - found[a]!.length).slice(0, Math.max(n, 0));
  return keep.sort((a, b) => a - b).map((k) => found[k]!);
}

export interface LibraryVoice {
  voice_id: unknown; public_owner_id: unknown; name: unknown; description: unknown; labels: unknown; preview_url: unknown;
}

const orNull = (v: unknown): unknown => (v === undefined ? null : v);

/** Proxies one search to the ElevenLabs shared-voice library. `fetcher` is the transport seam; a
 *  test passes a fake. */
export async function searchLibrary(
  ctx: ShowContext, query: Record<string, string | undefined>, fetcher: typeof fetch = fetch,
): Promise<LibraryVoice[]> {
  const key = process.env["ELEVENLABS_API_KEY"];
  if (key === undefined || key === "") {
    throw new CastingRefusal(503, "ELEVENLABS_API_KEY is not set in the console's environment");
  }
  const params = new URLSearchParams();
  const set = (name: string, value: string | undefined): void => {
    if (value !== undefined && value !== "") params.set(name, value);
  };
  set("search", query["q"]);
  set("gender", query["gender"]);
  set("age", query["age"]);
  set("accent", query["accent"]);
  params.set("language", String(ctx.show.audio?.["castingLanguage"] ?? "en"));
  params.set("page_size", String(MAX_PAGE_SIZE));
  let res: Response;
  try {
    res = await fetcher(`${SEARCH_URL}?${params.toString()}`, { headers: { "xi-api-key": key } });
  } catch {
    // The error's own text is not echoed: a transport error can carry the request, headers included.
    throw new CastingRefusal(502, "the ElevenLabs voice library could not be reached");
  }
  if (res.status !== 200) throw new CastingRefusal(502, `the ElevenLabs voice library answered ${res.status}`);
  let json: unknown;
  try { json = await res.json(); } catch { throw new CastingRefusal(502, "the ElevenLabs voice library answered with a body that is not JSON"); }
  const raw = (json as { voices?: unknown } | null)?.voices;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_PAGE_SIZE).map((item): LibraryVoice => {
    const v = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    return {
      voice_id: orNull(v["voice_id"]), public_owner_id: orNull(v["public_owner_id"]), name: orNull(v["name"]),
      description: orNull(v["description"]), labels: orNull(v["labels"]), preview_url: orNull(v["preview_url"]),
    };
  });
}

/** Writes `Production/casting/<slug>/shortlist.json`, the file `scripts/audition.py render` reads. */
export async function writeShortlist(ctx: ShowContext, slug: string, body: Record<string, unknown>): Promise<{ path: string; written_at: string }> {
  const dir = castingDir(ctx, slug);
  const voices = body["voices"];
  if (!Array.isArray(voices) || !voices.every((v) => typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as Record<string, unknown>)["voice_id"] === "string")) {
    throw new CastingRefusal(400, "voices must be an array of objects, each with a string voice_id");
  }
  const written_at = new Date().toISOString();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "shortlist.json"), JSON.stringify({ written_at, voices }, null, 2) + "\n", "utf8");
  return { path: path.relative(ctx.showRoot, path.join(dir, "shortlist.json")), written_at };
}

/** The audio files directly in a slug's directory, the parsed audition log (or null), and the parsed
 *  saved shortlist (or null; a malformed file reads as null). */
export async function listTakes(ctx: ShowContext, slug: string): Promise<{ takes: { file: string; voice_id: string | null }[]; log: unknown; shortlist: unknown }> {
  const dir = castingDir(ctx, slug);
  let names: string[] = [];
  try { names = await readdir(dir); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const takes = names.filter((n) => /\.(wav|mp3)$/.test(n)).sort().map((file) => {
    const m = /^(.+)-take\d+\.wav$/.exec(file);
    return { file, voice_id: m?.[1] ?? null };
  });
  let log: unknown = null;
  try { log = JSON.parse(await readFile(path.join(dir, "audition-log.json"), "utf8")); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !(err instanceof SyntaxError)) throw err;
  }
  let shortlist: unknown = null;
  try { shortlist = JSON.parse(await readFile(path.join(dir, "shortlist.json"), "utf8")); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !(err instanceof SyntaxError)) throw err;
  }
  return { takes, log, shortlist };
}

/** One audition job: `audition.py render` or `audition.py file`, spawned by a click, recorded on
 *  disk at `Production/casting/<slug>/jobs/<voice_id>.<kind>.json` so state survives the request
 *  that started it. A billed call is never re-issued automatically: one POST spawns one job, a
 *  live duplicate is refused upstream in `startAudition`/`startCast`, and nothing here retries. */
export interface AuditionJob {
  kind: "render" | "file";
  state: "queued" | "running" | "done" | "failed";
  voice_id: string;
  console_pid: number;
  pid?: number;
  started_at: string;
  finished_at?: string;
  error?: string;
}

const VOICE_ID_RE = /^[A-Za-z0-9]+$/;
const STALE_ERROR = "the render died or the console restarted; audition this voice again";

function jobsDir(ctx: ShowContext, slug: string): string { return path.join(castingDir(ctx, slug), "jobs"); }
function jobPath(ctx: ShowContext, slug: string, voiceId: string, kind: AuditionJob["kind"]): string {
  return path.join(jobsDir(ctx, slug), `${voiceId}.${kind}.json`);
}
async function writeJob(file: string, job: AuditionJob): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(job, null, 2) + "\n", "utf8");
}
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Every job on disk for one character, liveness-checked: a `queued` or `running` job owned by
 *  another console process, or a `running` job whose pid is gone, is rewritten as `failed` — the
 *  only way a row could otherwise say "rendering…" forever is a console restart mid-render. */
export async function readJobs(ctx: ShowContext, slug: string): Promise<AuditionJob[]> {
  const dir = jobsDir(ctx, slug);
  let names: string[] = [];
  try { names = await readdir(dir); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const jobs: AuditionJob[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const file = path.join(dir, name);
    let job: AuditionJob;
    try { job = JSON.parse(await readFile(file, "utf8")) as AuditionJob; } catch { continue; }
    const live = job.state === "queued" || job.state === "running";
    const foreign = job.console_pid !== process.pid;
    if (live && foreign) {
      // Another console's job with nobody to finish it: persist the failure so the state sticks.
      job = { ...job, state: "failed", finished_at: new Date().toISOString(), error: STALE_ERROR };
      await writeJob(file, job);
    } else if (job.state === "running" && (job.pid === undefined || !pidAlive(job.pid))) {
      // Our own child has exited but `runJob`'s terminal write has not landed yet. Report the gap
      // without persisting it: a write here races that terminal write and can bury a `done` under
      // a stale `failed` — the wedge behind the suite's 15s audition timeouts. The next poll reads
      // whatever `runJob` wrote; only a crashed handler leaves this view permanent.
      job = { ...job, state: "failed", error: STALE_ERROR };
    }
    jobs.push(job);
  }
  return jobs;
}

/** The lines an audition of this character will render, for the page to show: the TypeScript port
 *  of `extract_lines` over the need's episode script; when the prose never names them but an
 *  earlier audition pasted lines (`lines.txt`), those come back as `source: "pasted"` so a reload
 *  does not forget them; otherwise `source: "none"`. */
export async function auditionLines(ctx: ShowContext, slug: string): Promise<{ source: "script" | "pasted" | "none"; lines: string[] }> {
  const need = (await castingNeeds(ctx)).find((n) => n.slug === slug);
  if (need === undefined) return { source: "none", lines: [] };
  let script = "";
  try {
    script = await readFile(path.join(ctx.showRoot, ctx.episodesDir, need.episodeId, "script.md"), "utf8");
  } catch { /* a missing script reads the same as one that never names the character */ }
  const lines = extractAuditionLines(script, need.name, 3);
  if (lines.length > 0) return { source: "script", lines };
  try {
    const pasted = (await readFile(path.join(castingDir(ctx, slug), "lines.txt"), "utf8"))
      .split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (pasted.length > 0) return { source: "pasted", lines: pasted };
  } catch { /* no pasted lines either */ }
  return { source: "none", lines: [] };
}

/** One queue per (show, character): `audition.py` read-modify-writes `audition-log.json`, so two
 *  concurrent jobs on one character would lose updates. Jobs for different characters run freely. */
const auditionQueues = new Map<string, Promise<void>>();

/** Reservations close the async gap the on-disk duplicate check leaves open: two POSTs landing in
 *  the same few milliseconds would both read "no live job" before either had written a job file,
 *  and both would bill. A reservation is taken synchronously — no await between the check and the
 *  add — and released when the job leaves the queue, so exactly one of two simultaneous clicks
 *  spawns a render. Keys are `<showRoot>:<slug>:<voice_id>:<kind>`. */
const liveReservations = new Set<string>();
const reservationKey = (ctx: ShowContext, slug: string, voiceId: string, kind: AuditionJob["kind"]): string =>
  `${ctx.showRoot}:${slug}:${voiceId}:${kind}`;
function slugHasReservation(ctx: ShowContext, slug: string, kind?: AuditionJob["kind"]): boolean {
  const prefix = `${ctx.showRoot}:${slug}:`;
  return [...liveReservations].some((k) => k.startsWith(prefix) && (kind === undefined || k.endsWith(`:${kind}`)));
}

function enqueueJob(ctx: ShowContext, slug: string, voiceId: string, kind: AuditionJob["kind"], command: string[], argv: string[], queued: AuditionJob): AuditionJob {
  const key = `${ctx.showRoot}:${slug}`;
  const prev = auditionQueues.get(key) ?? Promise.resolve();
  const next = prev
    .then(() => runJob(ctx, slug, jobPath(ctx, slug, voiceId, kind), command, argv))
    .catch(() => undefined)
    .finally(() => { liveReservations.delete(reservationKey(ctx, slug, voiceId, kind)); });
  auditionQueues.set(key, next);
  return queued;
}

async function runJob(ctx: ShowContext, slug: string, jobFile: string, command: string[], argv: string[]): Promise<void> {
  const outFile = path.join(castingDir(ctx, slug), "audition.out");
  const before = await stat(outFile).then((s) => s.size).catch(() => 0);
  const job = JSON.parse(await readFile(jobFile, "utf8")) as AuditionJob;
  const [cmd, ...pre] = command;
  if (cmd === undefined) {
    await writeJob(jobFile, { ...job, state: "failed", finished_at: new Date().toISOString(), error: "the audition command is empty: nothing to spawn" });
    return;
  }
  const fd = openSync(outFile, "a");
  let child: ReturnType<typeof spawn>;
  try { child = spawn(cmd, [...pre, ...argv], { stdio: ["ignore", fd, fd] }); } finally { closeSync(fd); }
  // Attached in the same synchronous block as the spawn: a fast child's `close` can emit during
  // any await taken first, and an event emitted before its listener exists is simply lost — the
  // job would sit at `running` forever while the polls painted it failed.
  const exit = new Promise<number>((resolve) => {
    child.on("close", (c) => { resolve(c ?? -1); });
    child.on("error", () => { resolve(-1); });
  });
  await writeJob(jobFile, { ...job, state: "running", ...(child.pid !== undefined ? { pid: child.pid } : {}) });
  const code = await exit;
  const finished_at = new Date().toISOString();
  if (code === 0) {
    await writeJob(jobFile, { ...job, state: "done", ...(child.pid !== undefined ? { pid: child.pid } : {}), finished_at });
    return;
  }
  const text = await readFile(outFile, "utf8").catch(() => "");
  const tail = text.slice(before).slice(-400).trim();
  await writeJob(jobFile, {
    ...job, state: "failed", ...(child.pid !== undefined ? { pid: child.pid } : {}), finished_at,
    error: `exit ${code}${tail === "" ? "" : `: ${tail}`}`,
  });
}

/** The audition click: records the candidate on the shortlist (where `audition.py render` reads
 *  its `public_owner_id` from), writes pasted lines when the script never names the character,
 *  and queues one `render` job for that one voice. */
export async function startAudition(ctx: ShowContext, slug: string, body: Record<string, unknown>, command: string[]): Promise<AuditionJob> {
  checkSlug(slug);
  const voice = (typeof body["voice"] === "object" && body["voice"] !== null && !Array.isArray(body["voice"])
    ? body["voice"] : {}) as Record<string, unknown>;
  const voiceId = voice["voice_id"];
  if (typeof voiceId !== "string" || !VOICE_ID_RE.test(voiceId)) {
    throw new CastingRefusal(400, "voice.voice_id must match /^[A-Za-z0-9]+$/");
  }
  // Taken synchronously — the duplicate checks below await, and two clicks in that gap must not
  // both reach a spawn. Released in enqueueJob's finally, or in the catch below on any refusal.
  const resKey = reservationKey(ctx, slug, voiceId, "render");
  if (liveReservations.has(resKey)) throw new CastingRefusal(409, "this voice is already rendering; it appears below when it finishes");
  liveReservations.add(resKey);
  try {
    return await startAuditionReserved(ctx, slug, voiceId, voice, body, command);
  } catch (err) {
    liveReservations.delete(resKey);
    throw err;
  }
}

async function startAuditionReserved(ctx: ShowContext, slug: string, voiceId: string, voice: Record<string, unknown>, body: Record<string, unknown>, command: string[]): Promise<AuditionJob> {
  const need = (await castingNeeds(ctx)).find((n) => n.slug === slug);
  if (need === undefined) throw new CastingRefusal(409, "this character is not awaiting a voice");
  if (slugHasReservation(ctx, slug, "file")) throw new CastingRefusal(409, "casting is underway for this character; nothing else renders until it finishes");
  const jobs = await readJobs(ctx, slug);
  const castLive = jobs.find((j) => j.kind === "file" && (j.state === "queued" || j.state === "running"));
  if (castLive !== undefined) throw new CastingRefusal(409, "casting is underway for this character; nothing else renders until it finishes");
  const duplicate = jobs.find((j) =>
    j.kind === "render" && j.voice_id === voiceId && (j.state === "queued" || j.state === "running"));
  if (duplicate !== undefined) throw new CastingRefusal(409, "this voice is already rendering; it appears below when it finishes");

  const dir = castingDir(ctx, slug);
  await mkdir(dir, { recursive: true });
  const shortlistFile = path.join(dir, "shortlist.json");
  let voices: Record<string, unknown>[] = [];
  try {
    const cur = JSON.parse(await readFile(shortlistFile, "utf8")) as { voices?: unknown };
    if (Array.isArray(cur.voices)) voices = cur.voices as Record<string, unknown>[];
  } catch { /* absent or malformed: start fresh */ }
  if (!voices.some((v) => v["voice_id"] === voiceId)) voices.push(voice);
  await writeFile(shortlistFile, JSON.stringify({ written_at: new Date().toISOString(), voices }, null, 2) + "\n", "utf8");

  const argv = ["render", "--character", slug, "--voice", voiceId, "--episode", need.episodeId, "--show-root", ctx.showRoot];
  const lines = body["lines"];
  if (typeof lines === "string" && lines.trim() !== "") {
    const linesFile = path.join(dir, "lines.txt");
    await writeFile(linesFile, lines, "utf8");
    argv.push("--text", linesFile);
  }
  const queued: AuditionJob = { kind: "render", state: "queued", voice_id: voiceId, console_pid: process.pid, started_at: new Date().toISOString() };
  await writeJob(jobPath(ctx, slug, voiceId, "render"), queued);
  return enqueueJob(ctx, slug, voiceId, "render", command, argv, queued);
}

/** The cast click: queues one `audition.py file` job, which writes the LOCKED seat, deletes the
 *  losing auditioned voices, calibrates the winner, and commits. Refused while any job for the
 *  character is live — `file` rewrites `audition-log.json`, the same file a render writes. */
export async function startCast(ctx: ShowContext, slug: string, voiceId: string, direction: string, command: string[]): Promise<AuditionJob> {
  checkSlug(slug);
  if (!VOICE_ID_RE.test(voiceId)) throw new CastingRefusal(400, "voice_id must match /^[A-Za-z0-9]+$/");
  if (direction.trim() === "") throw new CastingRefusal(400, "a delivery direction is required to cast");
  // The mirror of startAudition's reservation, same reasoning: no await between check and add.
  if (slugHasReservation(ctx, slug)) throw new CastingRefusal(409, "casting waits for the current render to finish");
  const resKey = reservationKey(ctx, slug, voiceId, "file");
  liveReservations.add(resKey);
  try {
    const need = (await castingNeeds(ctx)).find((n) => n.slug === slug);
    if (need === undefined) throw new CastingRefusal(409, "this character is not awaiting a voice");
    const live = (await readJobs(ctx, slug)).find((j) => j.state === "queued" || j.state === "running");
    if (live !== undefined) throw new CastingRefusal(409, "casting waits for the current render to finish");
    const argv = ["file", "--character", slug, "--voice", voiceId, "--direction", direction, "--episode", need.episodeId, "--show-root", ctx.showRoot];
    const queued: AuditionJob = { kind: "file", state: "queued", voice_id: voiceId, console_pid: process.pid, started_at: new Date().toISOString() };
    await writeJob(jobPath(ctx, slug, voiceId, "file"), queued);
    return enqueueJob(ctx, slug, voiceId, "file", command, argv, queued);
  } catch (err) {
    liveReservations.delete(resKey);
    throw err;
  }
}

/** One take as a streamable body, or a refusal. */
export async function openTake(ctx: ShowContext, slug: string, file: string): Promise<{ body: ReadableStream; contentType: string }> {
  const dir = castingDir(ctx, slug);
  if (file !== path.basename(file) || file.includes("/") || file.includes("\\") || file.includes("..") || !/\.(wav|mp3)$/.test(file)) {
    throw new CastingRefusal(400, "file must be a bare .wav or .mp3 file name");
  }
  const abs = path.join(dir, file);
  try { if (!(await stat(abs)).isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" }); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CastingRefusal(404, `${file} is not in this character's casting directory`);
    throw err;
  }
  return {
    body: Readable.toWeb(createReadStream(abs)) as unknown as ReadableStream,
    contentType: file.endsWith(".mp3") ? "audio/mpeg" : "audio/wav",
  };
}
