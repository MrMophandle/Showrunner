import path from "node:path";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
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
  constructor(readonly status: 400 | 404 | 502 | 503, message: string) { super(message); }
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
