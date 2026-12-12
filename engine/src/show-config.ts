import path from "node:path";
import { readFile } from "node:fs/promises";
import { parseEpisodeId, type EpisodeId } from "./ids.js";

export class ShowConfigError extends Error { override readonly name = "ShowConfigError"; }

export const SHOW_CONFIG_FILE = "showrunner.json";

/** The default ceiling for `agents.autoRetryWeeklyUtilizationMax`, Ryan's ruling of 2026-10-15: a
 *  five-hour plan limit is waited out and retried on the engine's own authority only while the
 *  seven-day quota is below this percentage. It is a named constant because two readers must agree
 *  about it — `loadShowConfig` materialises it onto a config that names no `agents` group, and
 *  `engine/src/agent-step.ts` falls back to it for a `ShowConfig` built by hand — and because the
 *  number appears verbatim in the sentence the operator reads when a step refuses to retry. */
export const DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX = 65;

/** The show repository's root config. The engine reads promptsDir, models and airMap; the Python
 *  scripts read the rest through scripts/lib/showconfig.py against the same file. Paths are
 *  relative to the show root unless absolute. */
export interface ShowConfig {
  showName: string;
  showSlug: string;
  promptsDir: string;
  canonDir?: string;
  episodesDir?: string;
  productionDir?: string;
  models: { medium: string; large: string; writer: string; small?: string };
  /** Production id → [season, episode], for ids that aired under a production name. Plan F's
   *  rename to sXXeYY empties it. */
  airMap: Record<string, [number, number]>;
  /** What the engine's agent executor is allowed to decide on its own. `loadShowConfig`
   *  materialises the group with its default, so a config loaded through this file always answers
   *  the question; the field stays optional because a `ShowConfig` built by hand (every literal in
   *  the engine's own tests) never passed through the loader. */
  agents?: { autoRetryWeeklyUtilizationMax: number };
  output: { nasMount?: string; nasRoot: string; finalFilename?: string; mixFilename?: string; videoFilename?: string };
  audio?: Record<string, unknown>;
  /** The cast group, whose one key is `cast.index`: the show's record of who has a sheet, a face
   *  and a voice (`Canon/cast.json` by default, read through `castIndexPath` in cast.ts). Carried
   *  as a bag like `audio` and `visual` rather than typed, because the loader validates no key
   *  inside it and `castIndexPath` answers for a config that names none. */
  cast?: Record<string, unknown>;
  visual?: Record<string, unknown>;
  video?: Record<string, unknown>;
  publish?: Record<string, unknown>;
}

/** One key of `showrunner.json`, as a dotted path, with who requires it and the default where one
 *  exists. `requiredBy: "both"` is one of the eight keys both loaders refuse to run without;
 *  `"engine"` and `"scripts"` name a reader that fails by name when the key is absent and no default
 *  applies; `"none"` is a key with a default on every reader. **No row is `"engine"` today** — the
 *  fifty-nine rows are eight `both`, thirty-nine `scripts` and twelve `none`, counted on
 *  2026-11-04 (the sentence read forty-three and eleven, which was already out of step with the
 *  rows it described) — and the member is kept rather than dropped because the asymmetry is an
 *  accident of which reader grew first: the engine reads its own keys through optional accessors
 *  with fallbacks, and the first engine key that refuses a run by name belongs in this class
 *  rather than in a widened `"both"`. `readBy` names the readers in prose (a file name, or
 *  "engine"), so an author who sees the key in a config can find what it feeds.
 *  `init` writes every key here, and the test beside this file greps every `sc.value`/`sc.path`
 *  site in scripts/ to refuse a key the list does not carry. */
export interface ShowConfigKey { path: string; requiredBy: "engine" | "scripts" | "both" | "none"; default?: unknown; readBy: string }

/** Every key a show config carries, measured on 2026-10-03 from the readers themselves: the eight
 *  both loaders require, the keys the Python steps read through `sc.value`/`sc.path`, and the keys
 *  only the engine reads. It exists because the keys were discoverable nowhere but in the readers,
 *  so a new show's config could only be written by copying an existing one — `init` builds a config
 *  from these rows instead, and the grep test next door keeps the rows honest as the scripts change.
 *
 *  `default` is recorded only where a reader of that key supplies a fallback for it in code (an
 *  engine `??`/`str(...)` default, or a Python `default=` at every site of the key). The four
 *  `"none"` rows with no `default` are keys nothing reads yet, so no reader has a fallback to
 *  record; the eight required keys carry no `default` because no reader has one — `init` must
 *  obtain them. A `"scripts"` row can still carry a `default`: the engine defaults the key and a
 *  script requires it, which is why `requiredBy` and `default` are separate columns. */
export const SHOW_CONFIG_KEYS: readonly ShowConfigKey[] = [
  { path: "showName", requiredBy: "both", readBy: "engine (the loader below); scripts/publish-kit.py:89, scripts/nano-banana-generate.py:227" },
  { path: "showSlug", requiredBy: "both", readBy: "engine/src/show-config.ts (mixFilename, below); scripts/audio-mix.py:30, scripts/build-timeline.py:62, scripts/finalize-video.py:139" },
  { path: "promptsDir", requiredBy: "both", readBy: "engine/src/agent-step.ts:148 (where every agent step finds its prompt); no script reads it, and the scripts' loader requires it" },
  { path: "canonDir", requiredBy: "scripts", default: "Canon", readBy: "engine/src/pipelines/episode.ts:69 (defaulted); scripts/canon-diff.py:64, scripts/finalize-video.py:166 (no default)" },
  { path: "episodesDir", requiredBy: "scripts", default: "Episodes", readBy: "engine/src/pipelines/episode.ts:70, engine/src/needs.ts:69 (defaulted); scripts/publish-kit.py:98 (no default); scripts/canon-ledger.py:66 and scripts/shot-list-check.py:156 default it (the lint opens <episodesDir>/<episodeId>/script.md to count the scene headers a shot list owes a shot each)" },
  { path: "productionDir", requiredBy: "none", default: "Production", readBy: "engine/src/pipelines/episode.ts (the productionDir local in episodePipeline — a symbol rather than a line, because this row carried :62 after the assignment had moved to :69 and nothing checks a readBy citation), engine/src/needs.ts:70 (both defaulted); every Python step that builds an episode path, through scripts/lib/showconfig.py's production_dir(cfg), which defaults to \"Production\" so the two loaders agree about a config that omits the key. requiredBy is \"none\" rather than \"scripts\" because the helper defaults where the two retired scripts (check_layout.py, season-status.py) read the key with none; buildShowConfig writes every row regardless of requiredBy, so init's output does not change" },
  { path: "models.small", requiredBy: "none", readBy: "nothing yet: engine/src/agent-step.ts:252 resolves a step's tier name through models, and no step declares the small tier" },
  { path: "models.medium", requiredBy: "both", readBy: "engine/src/agent-step.ts:251-252 (the tier seven steps declare); console/server/what-happened.ts:223" },
  { path: "models.large", requiredBy: "both", readBy: "engine/src/agent-step.ts:251-252 (the tier one step declares)" },
  { path: "models.writer", requiredBy: "both", readBy: "engine/src/agent-step.ts:251-252 (the tier four steps declare)" },
  { path: "airMap", requiredBy: "both", readBy: "engine/src/show-config.ts (seasonOf, mixFilename), engine/src/pipelines/episode.ts:85; scripts/lib/showconfig.py (season_of)" },
  { path: "output.nasMount", requiredBy: "scripts", readBy: "scripts/finalize-video.py:164 (sc.path, no default); the loader accepts it and no engine step reads it" },
  { path: "output.nasRoot", requiredBy: "both", readBy: "engine/src/pipelines/episode.ts:332 (the nas-mounted guard); scripts/finalize-video.py:165" },
  { path: "output.finalFilename", requiredBy: "scripts", readBy: "scripts/finalize-video.py:138" },
  { path: "output.mixFilename", requiredBy: "scripts", default: "{slug} S{season:02d}E{episode:02d}.wav", readBy: "engine/src/show-config.ts (DEFAULT_MIX_PATTERN, below — defaulted); scripts/audio-mix.py:29, scripts/build-timeline.py:61 (no default)" },
  { path: "output.videoFilename", requiredBy: "scripts", default: "episode.mp4", readBy: "engine/src/pipelines/episode.ts:83 (defaulted); scripts/finalize-video.py:167, scripts/master-video.py:74 (no default)" },
  { path: "audio.sampleRate", requiredBy: "scripts", readBy: "scripts/audio-mix.py:44, scripts/design-voice.py:29, scripts/pace-qc.py:47, scripts/tts-generate.py:73" },
  { path: "audio.loudness.i", requiredBy: "scripts", readBy: "scripts/audio-mix.py:51, scripts/master-video.py:70 (the integrated-loudness target)" },
  { path: "audio.loudness.tp", requiredBy: "scripts", readBy: "scripts/audio-mix.py:52, scripts/master-video.py:71 (the true-peak ceiling)" },
  { path: "audio.loudness.lra", requiredBy: "scripts", readBy: "scripts/audio-mix.py:53, scripts/master-video.py:72 (the loudness range)" },
  { path: "audio.voiceDesignLoudnessI", requiredBy: "scripts", readBy: "scripts/design-voice.py:30" },
  { path: "audio.roomToneDb", requiredBy: "none", default: null, readBy: "scripts/audio-mix.py:46 (default=None — a show that wants no room-tone bed omits the key)" },
  { path: "audio.roomToneFundamentalHz", requiredBy: "scripts", readBy: "scripts/audio-mix.py:48, with no default and only when audio.roomToneDb is set: a show that asks for a bed must say what it is pitched at" },
  { path: "audio.tailOutSeconds", requiredBy: "scripts", readBy: "scripts/audio-mix.py:45, scripts/build-timeline.py:101" },
  { path: "audio.titleCardGapSeconds", requiredBy: "none", readBy: "nothing yet: only the ceiling audio.titleCardGapMaxSeconds is read (scripts/validate-manifest.py:70); a prompt can reach the key as {{show.audio.titleCardGapSeconds}} (engine/src/prompt-template.ts:66)" },
  { path: "audio.titleCardGapMaxSeconds", requiredBy: "scripts", readBy: "scripts/validate-manifest.py:70 (the manifest's title-card gap ceiling)" },
  { path: "audio.sceneTransitionGapSeconds", requiredBy: "none", readBy: "nothing yet: only the ceiling audio.sceneTransitionGapMaxSeconds is read (scripts/validate-manifest.py:71); a prompt can reach the key as {{show.audio.sceneTransitionGapSeconds}}" },
  { path: "audio.sceneTransitionGapMaxSeconds", requiredBy: "scripts", readBy: "scripts/validate-manifest.py:71 (the manifest's scene-transition gap ceiling)" },
  { path: "audio.authoredPauseRangeSeconds", requiredBy: "scripts", readBy: "scripts/validate-manifest.py:72 (the [PAUSE n] range, read as a two-element list)" },
  { path: "audio.narratorSpeakerKey", requiredBy: "scripts", readBy: "scripts/audio-mix.py:50, scripts/breath-qc.py:109, scripts/pace-qc.py:46" },
  { path: "audio.mainCast", requiredBy: "scripts", readBy: "scripts/validate-manifest.py:73 (the speaker keys a manifest may use without a guest WAV)" },
  { path: "audio.voiceRefsDir", requiredBy: "none", default: "Production/voice-refs", readBy: "nothing at this commit, and no script site names it. **Plan L1 (2026-10-31) removed both readers**: the `tts-script` step's `<voiceRefsDir>/refs.json` input and engine/src/needs.ts's voice lookup both read the voice registry, which the cast index replaced — and the index names each voice's WAV by path, so no reader has to build one. engine/src/pipelines/episode.ts still resolves the key into a local (kept for Plan L2's casting steps, which write the WAVs into the directory); the directory itself is where a show's voice references live" },
  { path: "audio.guestRefsDir", requiredBy: "none", default: "<productionDir>/<episodeId>/guest-refs", readBy: "the directory one episode's guest-voice WAVs sit in. **Plan L1 (2026-10-31) removed the engine's reader**: engine/src/needs.ts's `missingRefs` looked a speaking guest up by a WAV whose filename began with their slug in this directory, and now looks every guest up in cast.index like everybody else, so no engine step reads the key. It is still read by console/server/gates.ts:177 (`guestRefsDirOf`, which lists the directory at the casting gate and fences a pick to it) and still validated by `checkGuestRefsDir` below at config load; retiring the key is deferred to Plan L2. The value's literal `{episodeId}` placeholder is substituted with the run's episode id through formatFilename, which is why the key is written with the token rather than resolved: it is the one show path that is per-episode. **Validated at load**: `checkGuestRefsDir` below is called by `loadShowConfig` before it builds the config. A configured value is refused by name in three cases: one carrying no `{episodeId}` (one shared directory for every episode would let one episode's guest WAV satisfy every other episode's guest of the same name, so the shared case is not supported), one that is the empty string (absent is this row's default, and an empty value is a mistake in showrunner.json rather than a request for the default), and one that is not a string at all. A trailing slash is trimmed" },
  { path: "audio.qcRerenderCreditCap", requiredBy: "none", default: 1000, readBy: "scripts/pace-qc.py:67, scripts/truncation-qc.py:171 (default=1000 — the most credits the two QC scripts together may spend re-rendering one elevenlabs episode's takes, at 0.5 credits per character; qwen3 re-rolls are free and not capped)" },
  { path: "audio.voiceRegistry", requiredBy: "scripts", default: "Canon/voice-registry.md", readBy: "engine/src/pipelines/episode.ts:77 (defaulted to <canonDir>/voice-registry.md); scripts/validate-manifest.py:74 (sc.path, no default)" },
  { path: "visual.refs", requiredBy: "none", default: "Canon/refs.json", readBy: "retired by Plan L1 (2026-10-31): the cast index replaced it; read by nothing. The row stays because tools/src/init/config.ts:114 still writes the key into a new show's config and tools/test/config.test.ts:51 asks for a row behind every key init writes; retiring both is Plan L2's. An instance whose config still carries the key is not refused for it — no loader validates it and no reader opens the file" },
  { path: "visual.style", requiredBy: "none", default: "Canon/visual-style.md", readBy: "engine/src/pipelines/episode.ts:79 (the visualStyle local, defaulted), which declares it as an input of visual-direction and of each image-audit-<n>, so the agents that write and audit the shot list read the show's visual style. **No script reads it since spec 2026-11-04**: the renderer reads visual.styleConstants and visual.auditLaws instead (scripts/nano-banana-generate.py:225-226), the lint reads only episodesDir (scripts/shot-list-check.py:156) and the sheet reads no config key at all. requiredBy is therefore \"none\" — the engine defaults the key and no Python step fails by name without it" },
  { path: "visual.auditLaws", requiredBy: "scripts", readBy: "scripts/nano-banana-generate.py:226 (sc.path — the laws the renderer puts in front of the model, and the same file the image-audit-<n> agents judge against)" },
  { path: "visual.castingPileDir", requiredBy: "scripts", default: "Canon/characters", readBy: "engine/src/pipelines/episode.ts:80 (defaulted — the directory the assets commit carries); scripts/design-visual.py:80 (no default); scripts/cast-index-build.py:149 and scripts/cast-prune.py:113 default it. scripts/image-sheet.py stopped reading it when spec 2026-11-04 §4 made the sheet one list of shots" },
  { path: "visual.candidatesDir", requiredBy: "scripts", readBy: "scripts/design-visual.py:79 (sc.path — where the face designer writes its nano-banana candidates, one per brief)" },
  { path: "visual.shotFrame", requiredBy: "scripts", readBy: "scripts/build-timeline.py:102 (the frame size, read as a list). It is the one reader left: the face designer stopped reading it when spec 2026-11-04 §3.3 put faces on nano-banana, which takes no frame size. Spec 2026-11-04 §2.2 also names this key as the default behind a shot's own width/height, which the shot list carries per shot and no script resolves" },
  { path: "visual.styleConstants", requiredBy: "scripts", readBy: "scripts/nano-banana-generate.py:225 (appended to every shot's prompt), scripts/design-visual.py:84 (appended to every face brief, so a candidate is rendered in the show's own register)" },
  { path: "cast.index", requiredBy: "none", default: "Canon/cast.json", readBy: "engine/src/cast.ts (castIndexPath), engine/src/needs.ts, engine/src/pipelines/episode.ts; scripts/lib/castindex.py" },
  { path: "video.fps", requiredBy: "scripts", readBy: "scripts/build-timeline.py:99, scripts/shot-sheet.py:45" },
  { path: "video.crossfadeSeconds", requiredBy: "scripts", readBy: "scripts/build-timeline.py:100, scripts/shot-sheet.py:46" },
  { path: "video.compositionId", requiredBy: "none", default: "Episode", readBy: "nothing yet (O-03)" },
  { path: "video.titleCard", requiredBy: "scripts", readBy: "scripts/build-timeline.py:72, which refuses a value that is not an object" },
  { path: "video.titleCard.text", requiredBy: "scripts", readBy: "scripts/build-timeline.py:79" },
  { path: "video.titleCard.fontFamily", requiredBy: "scripts", readBy: "scripts/build-timeline.py:80" },
  { path: "video.titleCard.colors", requiredBy: "scripts", readBy: "scripts/build-timeline.py:81" },
  { path: "video.titleCard.fadeSeconds", requiredBy: "scripts", readBy: "scripts/build-timeline.py:78 (multiplied by video.fps into fadeFrames)" },
  { path: "publish.channelName", requiredBy: "scripts", readBy: "scripts/publish-kit.py:90" },
  { path: "publish.playlistUrl", requiredBy: "scripts", readBy: "scripts/publish-kit.py:91" },
  { path: "publish.playlistName", requiredBy: "scripts", readBy: "scripts/publish-kit.py:92" },
  { path: "publish.tags", requiredBy: "scripts", readBy: "scripts/publish-kit.py:93" },
  { path: "publish.category", requiredBy: "scripts", readBy: "scripts/publish-kit.py:94" },
  { path: "publish.standingCopy.weekly", requiredBy: "scripts", readBy: "scripts/publish-kit.py:95" },
  { path: "publish.standingCopy.aiDisclosure", requiredBy: "scripts", readBy: "scripts/publish-kit.py:96" },
  { path: "publish.guide", requiredBy: "scripts", default: "Canon/publishing-guide.md", readBy: "engine/src/pipelines/episode.ts:81 (defaulted); scripts/publish-kit.py:97 (no default)" },
  { path: "agents.autoRetryWeeklyUtilizationMax", requiredBy: "none", default: DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX, readBy: "engine/src/agent-step.ts (the usage-limit rule: a five-hour plan limit whose seven-day utilization is strictly below this ceiling is waited out in the worker and retried once; at or above it the step fails and asks the operator to resume) and engine/src/runner.ts (a `panel` step's weekly stop: at or above this ceiling a red round does not start another one, and the step fails with the operator's sentence instead — the run's only stop, since a review round has no cap). No script reads it, and the loader materialises the default, so a config that names neither the group nor the key still answers the question" },
];

function isRecord(v: unknown): v is Record<string, unknown> { return typeof v === "object" && v !== null && !Array.isArray(v); }

function str(obj: Record<string, unknown>, key: string, at: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v === "") throw new ShowConfigError(`${SHOW_CONFIG_FILE}: ${at}${key} must be a non-empty string`);
  return v;
}
function optStr(obj: Record<string, unknown>, key: string, at: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ShowConfigError(`${SHOW_CONFIG_FILE}: ${at}${key} must be a string`);
  return v;
}
function rec(obj: Record<string, unknown>, key: string, at: string): Record<string, unknown> {
  const v = obj[key];
  if (!isRecord(v)) throw new ShowConfigError(`${SHOW_CONFIG_FILE}: ${at}${key} must be an object`);
  return v;
}
function optRec(obj: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!isRecord(v)) throw new ShowConfigError(`${SHOW_CONFIG_FILE}: ${key} must be an object`);
  return v;
}

/** Refuses a configured `audio.guestRefsDir` by name, in the three shapes that are a mistake in
 *  `showrunner.json` rather than a choice. Absent is the key's default and loads.
 *
 *  **What this function does, as of Plan L1 (2026-10-31), is validate the shape of a key the
 *  engine no longer reads.** `missingRefs` used to look a speaking guest up by a WAV whose
 *  filename began with their slug in this directory; it looks every guest up in `Canon/cast.json`
 *  now, like everybody else, so no engine step reads the value. The one remaining reader is the
 *  console's TTS-manifest picker (`console/server/gates.ts`'s `guestRefsDirOf`, which lists the
 *  directory at the casting gate and fences a pick to it), and Plan L2 retires the key with the
 *  guest-refs convention. The loader goes on calling this so that a config naming the key by
 *  mistake fails at load, by name, with the dotted key in the message — the shape of refusal every
 *  other key in this loader gets — rather than reaching the console as a directory nobody can pick
 *  from. Exported so a caller holding a `ShowConfig` the loader never built can apply the same
 *  refusal instead of a second reading of the key; `loadShowConfig` below is its only caller
 *  today.
 *
 *  Why each shape is refused rather than honoured:
 *
 *  A value with no `{episodeId}` gives every episode one shared directory. One shared directory is
 *  not a supported layout: the takes in it are named for the guest and not for the episode, so the
 *  picker would offer an episode's gate every other episode's takes of the same name, and the
 *  refusal says so. (Before Plan L1 the same value also made the reference probe pass having
 *  proved nothing, which is the defect the check was written for, Plan H's H-14.)
 *
 *  An empty string is a mistake in `showrunner.json`, not a default: absent means "use
 *  `<productionDir>/<episodeId>/guest-refs`" and `""` means a scaffolding or templating step left
 *  the field blank, and collapsing the two would point the picker at a directory the show never
 *  named. This matches scripts/lib/showconfig.py's `production_dir`, which refuses `""`
 *  for `productionDir` by name for the same reason.
 *
 *  A value that is present and is not a string reached neither check before Plan H and silently
 *  took the default, which is the same fault in a third shape. */
export function checkGuestRefsDir(audio: Record<string, unknown> | undefined): void {
  const configured = audio?.["guestRefsDir"];
  if (configured === undefined) return;
  if (typeof configured !== "string") {
    throw new ShowConfigError(`${SHOW_CONFIG_FILE}: audio.guestRefsDir must be a string naming the directory one episode's guest-voice WAVs sit in, with {episodeId} in it — got ${typeof configured}`);
  }
  if (configured === "") {
    throw new ShowConfigError(`${SHOW_CONFIG_FILE}: audio.guestRefsDir is empty — an empty value is a mistake, not a default: omit the key to get <productionDir>/<episodeId>/guest-refs`);
  }
  if (!configured.includes("{episodeId}")) {
    throw new ShowConfigError(`${SHOW_CONFIG_FILE}: audio.guestRefsDir ${JSON.stringify(configured)} names no {episodeId} — one shared guest-references directory for every episode is not supported: a take in it is named for the guest and not for the episode, so the casting gate's picker would offer one episode's gate another episode's takes`);
  }
}

/** The weekly auto-retry ceiling a config declares, or the house default when it declares none.
 *  Refused by name — with the dotted key in the message, as every other refusal in this loader —
 *  unless it is an integer from 0 to 100 inclusive.
 *
 *  Exported for the same reason `checkGuestRefsDir` is: the number decides whether the engine waits
 *  five hours and retries a step on its own authority, and a caller holding a `ShowConfig` the
 *  loader never built (the engine's own test literals, and any future console-side reader) must get
 *  the same answer and the same refusal rather than a second interpretation of the key.
 *
 *  A non-integer is refused rather than rounded, and the string `"65"` rather than coerced, because
 *  the only thing worse than a config that is refused by name is one that silently reads as a
 *  ceiling nobody chose: at 0 the engine never retries, and at 100 it always does. */
export function autoRetryWeeklyUtilizationMax(agents: Record<string, unknown> | undefined): number {
  const configured = agents?.["autoRetryWeeklyUtilizationMax"];
  if (configured === undefined) return DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX;
  if (typeof configured !== "number" || !Number.isInteger(configured) || configured < 0 || configured > 100) {
    throw new ShowConfigError(`${SHOW_CONFIG_FILE}: agents.autoRetryWeeklyUtilizationMax must be an integer from 0 to 100 (the seven-day utilization percentage below which a five-hour limit is waited out and retried) — got ${JSON.stringify(configured)}`);
  }
  return configured;
}

export async function loadShowConfig(showRoot: string): Promise<ShowConfig> {
  const file = path.join(showRoot, SHOW_CONFIG_FILE);
  let raw: string;
  try { raw = await readFile(file, "utf8"); }
  catch (err) { throw new ShowConfigError(`${SHOW_CONFIG_FILE} could not be read at ${file}: ${(err as Error).message}`, { cause: err }); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (err) { throw new ShowConfigError(`${SHOW_CONFIG_FILE} at ${file} is not valid JSON: ${(err as Error).message}`, { cause: err }); }
  if (!isRecord(parsed)) throw new ShowConfigError(`${SHOW_CONFIG_FILE} must be a JSON object`);

  const models = rec(parsed, "models", "");
  const airRaw = rec(parsed, "airMap", "");
  const airMap: Record<string, [number, number]> = {};
  for (const [id, v] of Object.entries(airRaw)) {
    // The key is checked before the value: airMap answers "which season did this production id air
    // in", so every key must be a production id and nothing else. An aired id (sXXeYY) is refused
    // because it already carries its season in the id — seasonOf reads it off the id and never
    // consults the map (see seasonOf below), so a mapping for one could only ever be a second,
    // silently disagreeing answer. Anything parseEpisodeId refuses outright ("ep1") is refused here
    // with the key named, so the operator is pointed at the line rather than at the whole file.
    let parsedKey: EpisodeId | undefined;
    try { parsedKey = parseEpisodeId(id); } catch { parsedKey = undefined; }
    if (parsedKey === undefined || parsedKey.kind !== "production") {
      throw new ShowConfigError(`${SHOW_CONFIG_FILE}: airMap.${id} must be a production id (epNN)`);
    }
    if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => Number.isInteger(n) && (n as number) > 0)) {
      throw new ShowConfigError(`${SHOW_CONFIG_FILE}: airMap.${id} must be [season, episode] with positive integers`);
    }
    airMap[id] = [v[0] as number, v[1] as number];
  }
  const output = rec(parsed, "output", "");
  const small = optStr(models, "small", "models.");
  const nasMount = optStr(output, "nasMount", "output.");
  const finalFilename = optStr(output, "finalFilename", "output.");
  const mixFilename = optStr(output, "mixFilename", "output.");
  const videoFilename = optStr(output, "videoFilename", "output.");
  // The `audio` group is read here rather than only in the group loop below, so the one key inside
  // it this loader validates is refused before `cfg` exists: a config the loader returned is a
  // config every reader may trust, and `audio.guestRefsDir` is the first key that makes that worth
  // stating. The loop below assigns the value this line read instead of reading the key twice.
  const audio = optRec(parsed, "audio");
  checkGuestRefsDir(audio);
  // Read and validated before `cfg` exists, for the reason `audio.guestRefsDir` is: a config this
  // loader returned is a config every reader may trust. The group is materialised with its default
  // rather than left absent, so `cfg.agents.autoRetryWeeklyUtilizationMax` answers the question for
  // a config that names neither the group nor the key.
  const agents = { autoRetryWeeklyUtilizationMax: autoRetryWeeklyUtilizationMax(optRec(parsed, "agents")) };
  const cfg: ShowConfig = {
    showName: str(parsed, "showName", ""),
    showSlug: str(parsed, "showSlug", ""),
    promptsDir: str(parsed, "promptsDir", ""),
    models: {
      medium: str(models, "medium", "models."),
      large: str(models, "large", "models."),
      writer: str(models, "writer", "models."),
      ...(small !== undefined ? { small } : {}),
    },
    airMap,
    agents,
    output: {
      nasRoot: str(output, "nasRoot", "output."),
      ...(nasMount !== undefined ? { nasMount } : {}),
      ...(finalFilename !== undefined ? { finalFilename } : {}),
      ...(mixFilename !== undefined ? { mixFilename } : {}),
      ...(videoFilename !== undefined ? { videoFilename } : {}),
    },
  };
  for (const key of ["canonDir", "episodesDir", "productionDir"] as const) {
    const v = optStr(parsed, key, "");
    if (v !== undefined) cfg[key] = v;
  }
  if (audio !== undefined) cfg.audio = audio;
  for (const key of ["cast", "visual", "video", "publish"] as const) {
    const v = optRec(parsed, key);
    if (v !== undefined) cfg[key] = v;
  }
  return cfg;
}

/** The numeric season of an episode: read off an aired id, or looked up in the air map for a
 *  production id. Throws ShowConfigError when neither applies, so a prompt's {{season}} is never
 *  rendered from a guess. */
export function seasonOf(episodeId: string, airMap: Record<string, [number, number]>): number {
  const id = parseEpisodeId(episodeId);
  if (id.kind === "aired") return id.season;
  const mapped = airMap[id.raw];
  if (!mapped) throw new ShowConfigError(`no season for production id ${id.raw}: it is not in airMap`);
  return mapped[0];
}

export function resolveShowPath(showRoot: string, p: string): string {
  return path.isAbsolute(p) ? p : path.join(showRoot, p);
}


/** Renders an output-filename pattern the way scripts/lib/showconfig.py's format_filename does,
 *  so the engine and the scripts name the same file: `{name}` substitutes as is and `{name:02d}`
 *  zero-pads a number to that width. Nothing else of Python's format grammar is supported, and
 *  an unknown name is an error rather than a hole in a path. */
export function formatFilename(pattern: string, vars: Record<string, string | number>): string {
  return pattern.replace(/\{([A-Za-z_][A-Za-z0-9_]*)(?::0(\d+)d)?\}/g, (_whole, name: string, width?: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) throw new ShowConfigError(`filename pattern ${JSON.stringify(pattern)}: unknown name ${JSON.stringify(name)}`);
    const v = vars[name];
    return width !== undefined ? String(v).padStart(Number(width), "0") : String(v);
  });
}

const DEFAULT_MIX_PATTERN = "{slug} S{season:02d}E{episode:02d}.wav";
/** scripts/audio-mix.py's name for the mix of an episode that has no season: a production id
 *  the air map does not place. Mirrored here so the pipeline can declare the file as an input. */
const UNMAPPED_MIX = "episode.wav";

/** The basename of an episode's mixed WAV, as scripts/audio-mix.py writes it. */
export function mixFilename(show: ShowConfig, episodeId: string): string {
  const id = parseEpisodeId(episodeId);
  const slot = id.kind === "aired" ? [id.season, id.episode] as const : show.airMap[id.raw];
  if (!slot) return UNMAPPED_MIX;
  return formatFilename(show.output.mixFilename ?? DEFAULT_MIX_PATTERN, { slug: show.showSlug, season: slot[0], episode: slot[1], episodeId });
}
