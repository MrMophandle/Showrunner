import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import {
  deriveRunState, describePipeline, episodePipeline, formatFilename, handEdits, mixFilename,
  parseEpisodeId, planGoBack,
  slugName, type Event, type ShowConfig,
} from "@showrunner/engine";
import type { CastingGuest, GateArtifact, GateView } from "../shared/types.js";
import { roundOf, type RunStore } from "./runs.js";
import type { ShowContext } from "./show.js";

/** The gate view: what the showrunner is being asked, and the file the question is about.
 *
 *  A gate's message is prose the pipeline rendered, and prose alone is not a decision — "approve
 *  the outline" means nothing without the outline. So every one of the seven gates is mapped here
 *  to the artifacts it refers to, as urls the artifact route serves. The table is the only place
 *  in the console that knows which file a gate is about, and it is keyed on the gate's step id so
 *  a pipeline that renames a gate loses its artifacts loudly (an empty list) rather than silently
 *  showing the wrong file.
 *
 *  Every url carries the show key, because every api route lives under `/api/shows/:show/` and
 *  these urls are handed to the client complete. `artifactUrl` is the one builder, and it takes
 *  the key from the `ShowContext` this table is already given. */

/** Which `results` entries of a run are verdicts, and so belong in the gate view.
 *
 *  Two tests, both of them derived from the pipeline rather than from a list of step ids. The
 *  step must be an **agent step the pipeline description marks with a `schemaFile`** — which is
 *  what a verdict is: the parsed output of a schema whose shape the pipeline declared. And the
 *  result must be shaped like one, an object carrying a `pass` field, since a schema-bearing step
 *  whose log predates its schema would otherwise put an arbitrary result on the verdict board.
 *
 *  The verdict-shaped results of the episode pipeline are the six reviewers (`tone-check`,
 *  `flow-check`, `character-check`, `structure-check`, `environment-check`, `repetition-check`),
 *  the two canon reviews (`canon-review-outline`, `canon-review-script`) and the three image
 *  audits — every one of them an agent step with a `schemaFile`. A hard-coded id list would be a
 *  second place to edit whenever a reviewer is added, and the one nobody remembers: the gate view
 *  would quietly stop showing the new reviewer's verdict. The structural test alone was the other
 *  extreme: a guard whose `check` happens to return `{pass, message}` is not a verdict the
 *  showrunner is being asked to weigh, and neither is anything a future step returns that merely
 *  looks like one. A gate's own answer payload (`{approved, waitedMs, attempt, …}`) fails both. */
function isVerdict(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "pass" in value;
}

/** A show-relative path as a url the artifact route serves. Each segment is encoded on its own,
 *  so a separator stays a separator and a space in a filename — the mix is
 *  `<Slug> S02E01.wav` — does not break the url.
 *
 *  **The show key is built in here rather than prefixed by the client**, because this is the only
 *  function in the console that knows the artifact route's address and the route's shape has to
 *  live in exactly one place. A client that prefixed a server-given url would be a second
 *  declaration of that shape, and the gate view's urls are handed out already complete — the Gate
 *  page fetches them verbatim, with nothing of its own to add.
 *
 *  The parameters are in the url's own order (`shows/<key>/episodes/<id>/files/<path>`), so a call
 *  site reads as the address it produces. */
export function artifactUrl(showKey: string, episodeId: string, showRelative: string): string {
  const encoded = showRelative.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `/api/shows/${encodeURIComponent(showKey)}/episodes/${encodeURIComponent(episodeId)}/files/${encoded}`;
}

/** Whether a path exists, used for the one artifact whose identity depends on the disk: the final
 *  gate shows the mastered video when mastering has run and the raw render when it has not. */
async function exists(absolute: string): Promise<boolean> {
  try { await stat(absolute); return true; } catch { return false; }
}

/** A file artifact: one url, no listing. */
function file(showKey: string, episodeId: string, kind: GateArtifact["kind"], showRelative: string, label?: string): GateArtifact {
  return {
    kind, label: label ?? path.posix.basename(showRelative), path: showRelative,
    url: artifactUrl(showKey, episodeId, showRelative),
  };
}

/** A directory artifact: the same url twice, which is what marks it as a directory. See
 *  `GateArtifact` in `shared/types.ts` for why `listUrl` is not a different address. */
function dir(showKey: string, episodeId: string, kind: GateArtifact["kind"], showRelative: string, label: string): GateArtifact {
  const url = artifactUrl(showKey, episodeId, showRelative);
  return { kind, label, path: showRelative, url, listUrl: url };
}

/** The artifacts one gate refers to, every path relative to the show root and under one of the
 *  episode's own two trees — `<episodesDir>/<id>/` or `<productionDir>/<id>/` — because those are
 *  the only two the artifact route serves.
 *
 *  `Canon/` is deliberately absent even from `canon-gate`, whose whole subject is a change to the
 *  shared canon: the reviewable form of that change is the patch the `canon-diff` step writes
 *  into the episode's production directory and the ledger row the pipeline writes into the
 *  episode's own directory, so the gate is fully answerable without the route ever handing out
 *  the show's shared canon tree. */
export async function gateArtifacts(ctx: ShowContext, episodeId: string, gateId: string): Promise<GateArtifact[]> {
  const ep = `${ctx.episodesDir}/${episodeId}`;
  const prod = `${ctx.productionDir}/${episodeId}`;
  switch (gateId) {
    case "outline-gate":
      return [file(ctx.key, episodeId, "markdown", `${ep}/outline.md`)];
    case "script-gate":
      return [file(ctx.key, episodeId, "markdown", `${ep}/script.md`)];
    case "casting-gate": {
      // The voices first: the decision at this gate is about the guest takes, and the manifest is
      // what the takes are cast into (Ryan, 2026-10-30: "I want to jump RIGHT to the voices").
      //
      // The directory is `guestRefsDirOf`'s and not a hardcoded `guest-refs`, so that **this
      // artifact's `path` and the casting block's `dir` are one string for every show**: the page
      // lists this artifact and sends `${artifact.path}/<take>` as the pick, which the answer
      // route then checks against `guestRefsDirOf` again — two spellings here would list one
      // directory and pick from another, and for a show that configures `audio.guestRefsDir`
      // every pick would be refused by name. The label follows the directory for the same reason:
      // a pane headed `guest-refs/` over the contents of `voices/` is the same disagreement in
      // the one place the operator reads it.
      //
      // The artifact is declared whether or not the directory exists. Since Plan L1 (2026-10-31)
      // filed every voice in `Canon/cast.json`, an episode whose speakers are all filed has no
      // candidate takes at all and the listing route answers 404 — which the page draws as one
      // quiet line rather than an error pane (`AudioArtifact`, `src/pages/Gate.tsx`, F1 of the
      // whole-branch review). Testing for the directory here instead would drop the pane, and the
      // gate would then differ in shape between two episodes for a reason the operator cannot
      // see; one sentence saying where the voices came from is the more honest empty state.
      const refs = guestRefsDirOf(ctx.show, episodeId);
      return [
        dir(ctx.key, episodeId, "audio", refs, `${path.posix.basename(refs)}/`),
        file(ctx.key, episodeId, "json", `${prod}/tts-script.json`),
      ];
    }
    case "audio-gate":
      return [file(ctx.key, episodeId, "audio", `${prod}/audio/${mixFilename(ctx.show, episodeId)}`)];
    case "image-gate":
      return [
        dir(ctx.key, episodeId, "images", `${prod}/images`, "images/"),
        file(ctx.key, episodeId, "markdown", `${prod}/images/IMAGE-SHEET.md`),
      ];
    case "final-gate": {
      const mastered = `${prod}/video/episode-mastered.mp4`;
      const rendered = `${prod}/video/${ctx.show.output.videoFilename ?? "episode.mp4"}`;
      const video = (await exists(path.join(ctx.showRoot, mastered))) ? mastered : rendered;
      return [file(ctx.key, episodeId, "video", video), file(ctx.key, episodeId, "json", `${ep}/publish.json`)];
    }
    case "canon-gate":
      return [
        file(ctx.key, episodeId, "diff", `${prod}/canon-diff.patch`),
        file(ctx.key, episodeId, "markdown", `${ep}/canon-ledger.md`),
      ];
    default:
      return [];
  }
}

/** One episode's guest-reference directory, show-relative: the show's `audio.guestRefsDir` with
 *  its `{episodeId}` token substituted and any trailing slash trimmed, or
 *  `<productionDir>/<episodeId>/guest-refs` when the key is absent.
 *
 *  **This is the only implementation of the rule.** The engine had one — `guestRefsDir` in
 *  `needs.ts`, which the `refs-ready` guard globbed a speaking guest's takes from — and Plan L1
 *  (2026-10-31) deleted it with the guest probe: the probe reads `Canon/cast.json` now, so no
 *  engine step resolves this key. What is left is this function and its one caller, the
 *  TTS-manifest picker at the casting gate, which lists the directory and fences a pick to it.
 *  Plan L2 moves that picker to `Production/<episodeId>/casting/<slug>/` and retires the key with
 *  the guest-refs convention; until then this is where the rule lives, which is why it is
 *  exported and documented here rather than treated as a copy of something.
 *
 *  `checkGuestRefsDir` is deliberately not called: every `ShowConfig` the console holds came from
 *  `loadShowConfig`, which already refuses a configured value that carries no `{episodeId}`, an
 *  empty one, and one that is not a string. `formatFilename` still throws by name on an unknown
 *  token (`{epId}`) exactly as it does for the engine, and the console already reaches that same
 *  throw through `missingRefs` (`server/episodes.ts:47`), so a misconfigured show gains no new
 *  failure here.
 *
 *  **A configured directory outside the episode's own two trees can be named here and not picked
 *  from.** The artifact fence serves `<episodesDir>/<id>/` and `<productionDir>/<id>/` and
 *  nothing else (`resolveArtifactPath`, `server/artifacts.ts`), so a show whose guest references
 *  sit at `Voices/<id>/guests` has its takes listed at the gate and every pick refused by the
 *  fence. That is the fence's rule and not this function's: widening it would hand out a path
 *  outside the episode, which is the one thing the artifact route exists to refuse. */
export function guestRefsDirOf(show: ShowConfig, episodeId: string): string {
  const configured = show.audio?.["guestRefsDir"];
  if (typeof configured === "string") return formatFilename(configured, { episodeId }).replace(/\/+$/, "");
  return `${show.productionDir ?? "Production"}/${episodeId}/guest-refs`;
}

/** The casting gate's guests from the episode's manifest, or undefined when there is no manifest
 *  to read or it has no guests — the page then lists the takes without a choice, as it did before.
 *
 *  Read from the manifest rather than from the guest-refs listing, because the manifest is the
 *  file a pick changes and the only place that says which cast names are guests: a directory of
 *  WAVs names takes, not casting. An unreadable or unparseable manifest is undefined and not an
 *  error, so a gate whose `tts-script.json` the agent has not written yet still draws. */
export async function castingOf(ctx: ShowContext, episodeId: string, events: Event[] = []): Promise<GateView["casting"]> {
  const manifestRel = `${ctx.productionDir}/${episodeId}/tts-script.json`;
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(path.join(ctx.showRoot, manifestRel), "utf8")); } catch { return undefined; }
  const cast = (parsed as { cast?: unknown })?.cast;
  if (typeof cast !== "object" || cast === null) return undefined;
  // The run's last approved casting answer carries the showrunner's picks (spec 2026-12-11 §3.5),
  // which is the copy that survives tts-script rebuilding the manifest. A re-asked casting gate —
  // and equally an ordinary rejection round — pre-selects from it, so an unchanged casting is one
  // click of approve.
  let picks: Record<string, unknown> = {};
  for (const e of events) {
    if (e.kind !== "gate_answered" || e.stepId !== "casting-gate" || e.payload["approved"] !== true) continue;
    // Every approved answer speaks, including one that carried no picks: approving with nothing
    // selected is a decision too, and it supersedes an older answer's picks — otherwise a take the
    // showrunner last decided against would come back pre-selected.
    const p = e.payload["picks"];
    picks = typeof p === "object" && p !== null && !Array.isArray(p) ? p as Record<string, unknown> : {};
  }
  const guests: CastingGuest[] = [];
  for (const [name, entry] of Object.entries(cast as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as { ref?: unknown; guest?: unknown };
    if (e.guest !== true || typeof e.ref !== "string") continue;
    // The prior pick is handed over verbatim, gone or not: whether it is still among the listed
    // takes is the page's question, answered against the directory listing the page draws — and a
    // pick whose take is gone is exactly what the page must name rather than silently select.
    const picked = picks[name];
    guests.push({ name, slug: slugName(name), current: e.ref, ...(typeof picked === "string" ? { prior: picked } : {}) });
  }
  if (guests.length === 0) return undefined;
  return { dir: guestRefsDirOf(ctx.show, episodeId), guests };
}

/** The open gate of one run as the Gate page draws it, or undefined when no gate is open — which
 *  is every run that is working, finished or crashed, and is a 404 on the route.
 *
 *  The attempt comes from the log and is handed back to the client, which returns it as
 *  `expectedAttempt` on the answer: that round trip is what makes an answer written against a
 *  superseded message refusable rather than silently applied to a newer ask. */
export async function gateView(ctx: ShowContext, store: RunStore, episodeId: string, runId: string): Promise<GateView | undefined> {
  parseEpisodeId(episodeId);
  const { events } = await store.get(episodeId, runId);
  const state = deriveRunState(events);
  const gate = state.openGate;
  if (gate === undefined) return undefined;

  // Built per episode, never cached: every step's paths are the episode's own. The description is
  // consulted for two things — the gate's attempt cap, which the operator needs to know how many
  // rejections are left before the gate gives up, and which steps are schema-bearing agent steps,
  // which is what makes a result a verdict.
  const pipeline = episodePipeline({ show: ctx.show, episodeId, engineRoot: ctx.engineRoot });
  const description = describePipeline(pipeline);
  const described = description.steps.find((s) => s.id === gate.stepId);
  const maxAttempts = described?.maxAttempts;
  // The gate's standing purpose, from the pipeline and never from the log: `gate.message` is the
  // show's prompt rendered for this run, while the purpose is the engine's own sentence about the
  // gate, which a run logged before the field existed must still show (Ryan's ruling, 2026-11-06).
  // Empty for a gate the pipeline no longer declares, which is the same loud-but-harmless silence
  // `gateArtifacts` gives a renamed gate: the page then draws no purpose line rather than guessing.
  const purpose = described?.purpose ?? "";
  const schemaBearing = new Set(
    description.steps.filter((s) => s.kind === "agent" && s.schemaFile !== undefined).map((s) => s.id),
  );

  const verdicts: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state.results)) {
    if (schemaBearing.has(key) && isVerdict(value)) verdicts[key] = value;
  }
  const rejected = state.results[`${gate.stepId}:rejections`];
  const rejections = Array.isArray(rejected) ? rejected.map((note) => String(note)) : [];

  // How many rounds the review panel took and what they cost. Read with the same function the Run
  // view and the Board's rows use (`roundOf`, `server/runs.ts`), so the head of this page, the
  // Board's situation line and the gate's own rendered message all name one number. Absent for a
  // gate no panel precedes, which is every gate here but `script-gate`.
  const round = roundOf(events);

  // The casting gate alone carries its guests, so the answer can name a take per guest. Every
  // other gate asks about one artifact and has nothing to choose between.
  const casting = gate.stepId === "casting-gate" ? await castingOf(ctx, episodeId, events) : undefined;

  // The gates the showrunner may go back to from here (spec 2026-12-09 §4.3): every gate for which
  // the engine's `planGoBack` answers ok with the open gate as `from`. That one call is the whole
  // test, upstream of the open gate and last gate event an approval, so the page and the engine
  // cannot disagree about what may be returned to. Pipeline order is the description's order.
  const returnable = description.steps
    .filter((s) => s.kind === "gate" && s.id !== gate.stepId && planGoBack(pipeline, events, gate.stepId, s.id).ok)
    .map((s) => ({ stepId: s.id, purpose: s.purpose ?? "" }));

  // The markdown artifacts edited since the step that wrote them (§5.3), by the engine's own test.
  const artifacts = await gateArtifacts(ctx, episodeId, gate.stepId);
  const edited = await handEdits(
    { runId, episodeId, showRoot: ctx.showRoot, results: {}, events },
    artifacts.filter((a) => a.kind === "markdown").map((a) => a.path),
  );
  const handEdited = edited.map((h) => ({ path: h.file, recordedBy: h.recordedBy }));

  return {
    episodeId,
    runId,
    stepId: gate.stepId,
    attempt: gate.attempt,
    openedAt: gate.openedAt,
    purpose,
    message: gate.message,
    artifacts,
    verdicts,
    rejections,
    returnable,
    handEdits: handEdited,
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(round !== undefined ? { round } : {}),
    ...(casting !== undefined ? { casting } : {}),
  };
}
