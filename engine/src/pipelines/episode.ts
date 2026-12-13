import path from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import { EventLog } from "../events.js";
import { deriveRunState } from "../state.js";
import { formatAired, parseEpisodeId } from "../ids.js";
import { mixFilename, seasonOf, type ShowConfig } from "../show-config.js";
import { missingBibleFiles } from "../bible.js";
import { castIndexPath, loadCastIndex, noCastIndexLine } from "../cast.js";
import { missingRefs, missingShowrunnerImages } from "../needs.js";
import { handEdits } from "../provenance.js";
import type { StageMap } from "../stages.js";
import { verdictPass } from "../steps.js";
import { panelIsRed } from "../agent-step.js";
import type { AgentStep, GuardStep, LoopStep, NestedAgentStep, PanelStep, Pipeline, RunContext, ScriptStep, Step, StepId } from "../steps.js";

/** The name every episode run records in its run_started event and its log path. It is a
 *  constant rather than a literal at the call sites because the console, the run log and the
 *  pipeline have to agree on one spelling to find each other's records. */
export const EPISODE_PIPELINE_NAME = "episode";

/** Everything `episodePipeline` needs to build one episode's step list, and nothing else: the
 *  show's config supplies every path and name, the episode id supplies the rest, and the engine
 *  root locates the scripts and the renderer. No show is named in this file; a second show
 *  builds the same pipeline by passing its own config. */
export interface EpisodePipelineOptions {
  show: ShowConfig;
  episodeId: string;
  /** Absolute path of the engine repository checkout; `scripts/` and `render/` are under it. */
  engineRoot: string;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The stage each gate opens and each completion reaches (spec §3.2). Each `approved` key is the
 *  step the retired `stamp-*` step of that stage depended on, because nothing stamps a stage any
 *  more: the six STATUS.md stamp steps retired with console v1, and each one's own dependency is
 *  reached at the same point in the walk the stamp was. So OUTLINE, SCRIPT, CASTING and AUDIO are
 *  keyed on their gates, and a step id appearing in both `gates` and `approved` is legal and
 *  intended (see `validateStageMap` in engine/src/stages.ts), as ASSEMBLY already was on
 *  final-gate; IMAGES is keyed on image-sheet-final, which is the step stamp-images depended on,
 *  and not on image-gate two steps earlier. PUBLISH_KIT is keyed on the later of the two steps
 *  that follow finalize; CANON on the commit rather than the gate, which carries a `when` (F-05). */
export const EPISODE_STAGE_MAP: StageMap = {
  gates: {
    "outline-gate": "DRAFT_OUTLINE", "script-gate": "DRAFT_SCRIPT", "casting-gate": "DRAFT_CASTING", "audio-gate": "DRAFT_AUDIO",
    "image-gate": "DRAFT_IMAGES", "final-gate": "DRAFT_ASSEMBLY", "canon-gate": "DRAFT_CANON",
  },
  approved: {
    "outline-gate": "OUTLINE", "script-gate": "SCRIPT", "casting-gate": "CASTING", "audio-gate": "AUDIO",
    "image-sheet-final": "IMAGES", "final-gate": "ASSEMBLY", "publish-kit": "PUBLISH_KIT", "canon-commit": "CANON",
  },
  final: "COMPLETE",
};

const REVIEWERS = ["tone-check", "flow-check", "character-check", "structure-check", "environment-check", "repetition-check", "dialogue-check"] as const;

function str(v: unknown, fallback: string): string { return typeof v === "string" && v !== "" ? v : fallback; }
function verdictField(v: unknown, key: string): unknown { return typeof v === "object" && v !== null ? (v as Record<string, unknown>)[key] : undefined; }
async function isDir(p: string): Promise<boolean> { try { return (await stat(p)).isDirectory(); } catch { return false; } }

/** One typed pipeline per episode: the four Archon workflows as four phases of one step list, so
 *  the ordering rules of spec §1 are dependency edges and one run log holds the episode's whole
 *  history. Every path and name below comes from the show config or the episode id; the engine
 *  repository names no show. */
export function episodePipeline(opts: EpisodePipelineOptions): Pipeline {
  const { show, episodeId, engineRoot } = opts;
  parseEpisodeId(episodeId);
  const canonDir = show.canonDir ?? "Canon";
  const episodesDir = show.episodesDir ?? "Episodes";
  const productionDir = show.productionDir ?? "Production";
  const scriptsDir = path.join(engineRoot, "scripts");
  const renderDir = path.join(engineRoot, "render");
  const ep = `${episodesDir}/${episodeId}`;
  const prod = `${productionDir}/${episodeId}`;
  const voiceRefsDir = str(show.audio?.["voiceRefsDir"], "Production/voice-refs"); void voiceRefsDir; // read by no step since Plan L1 (2026-10-31) took the tts-script input to the cast index; kept for Plan L2's casting steps, which write the WAVs into the directory — see the audio.voiceRefsDir row in show-config.ts
  const voiceRegistry = str(show.audio?.["voiceRegistry"], `${canonDir}/voice-registry.md`);
  const castIndex = castIndexPath(show);   // `cast.index`, or <canonDir>/cast.json — one rule, in cast.ts
  const visualStyle = str(show.visual?.["style"], `${canonDir}/visual-style.md`);
  const castingPileDir = str(show.visual?.["castingPileDir"], `${canonDir}/characters`);
  const publishingGuide = str(show.publish?.["guide"], `${canonDir}/publishing-guide.md`);
  const compositionId = str(show.video?.["compositionId"], "Episode");
  const videoFilename = show.output.videoFilename ?? "episode.mp4";
  let season: number | undefined;
  try { season = seasonOf(episodeId, show.airMap); } catch { season = undefined; }

  // The bible every writing and reviewing step reads, the cast index among it. The index is in the
  // spine because the ingestion rule (spec 2026-10-31 §1.2a) makes it the first file those prompts
  // open — who exists, and where their sheet is — and a prompt's input must be declared or the
  // step's hash cannot change when a character is cast between two attempts. It is the one
  // `Canon/` input `bible-ready`'s cross-check exempts (`episode-pipeline.test.ts`'s
  // NOT_THE_BIBLE): its completeness is the reference probe's report, not the bible's.
  const canonSpine = [
    `${canonDir}/world-overview.md`, `${canonDir}/technology.md`, `${canonDir}/timeline.md`, `${canonDir}/continuity-ledger.md`,
    `${canonDir}/series-arc.md`, `${canonDir}/episode-formula.md`, `${canonDir}/story-craft.md`, `${canonDir}/style-guide.md`,
    castIndex,
    ...(season !== undefined ? [`${canonDir}/season-${season}.md`] : []),
  ];
  const outline = `${ep}/outline.md`;
  const script = `${ep}/script.md`;
  const premise = `${ep}/premise.md`;
  const lockedBeats = `${ep}/locked-beats.md`;
  const canonLedger = `${ep}/canon-ledger.md`;
  const publishJson = `${ep}/publish.json`;
  const ttsScript = `${prod}/tts-script.json`;
  const manifest = `${prod}/audio/manifest.json`;
  const mix = `${prod}/audio/${mixFilename(show, episodeId)}`;
  const prompts = `${prod}/images/prompts.json`;
  const imageSheet = `${prod}/images/IMAGE-SHEET.md`;
  const timeline = `${prod}/video/timeline.json`;
  /** The generated shots' PNGs — every listed shot except one the showrunner made himself, whose
   *  file is his decision and is never swept (spec 2026-12-11 §3.4, Ryan's ruling of 2026-12-11).
   *  An unreadable or absent shot list answers nothing: a stage that never ran has nothing to
   *  sweep, and a return must not fail over it. */
  const generatedShotFiles = async (showRoot: string): Promise<string[]> => {
    let doc: unknown;
    try { doc = JSON.parse(await readFile(path.join(showRoot, prompts), "utf8")); } catch { return []; }
    const shots = typeof doc === "object" && doc !== null && Array.isArray((doc as Record<string, unknown>)["shots"])
      ? ((doc as Record<string, unknown>)["shots"] as unknown[]) : [];
    return shots
      .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
      .filter((s) => s["source"] !== "showrunner" && typeof s["id"] === "string")
      // The id names one file in the images directory and nothing else. The shot list is
      // agent-written and this list feeds a recursive delete, so an id carrying a path separator
      // or a `..` names no file here — `goBack`'s own fence would refuse the whole return over
      // it, and a corrupt id must not block the showrunner's way back.
      .filter((s) => /^[^/\\]+$/.test(String(s["id"])) && String(s["id"]) !== ".." && String(s["id"]) !== ".")
      .map((s) => `${prod}/images/${String(s["id"])}.png`);
  };
  const video = `${prod}/video/${videoFilename}`;
  const mastered = `${prod}/video/episode-mastered.mp4`;
  const runsDir = `${prod}/runs`;

  /** argv for one of the engine's Python steps: uv runs it inside the engine's scripts project,
   *  with the show root as cwd (the executor's default) and the episode id first. */
  const py = (name: string, ...args: string[]) => (): string[] =>
    ["uv", "run", "--project", scriptsDir, "python", path.join(scriptsDir, name), episodeId, ...args];

  const commit = (id: StepId, dependsOn: StepId[], message: string, paths: string[]): ScriptStep =>
    ({ kind: "script", id, dependsOn, argv: py("git-commit.py", "--message", message, "--", ...paths), timeoutMs: 30_000 });

  /** One panel member. It depends on `revise` as well as on `draft`, and that edge is load-bearing
   *  at the console's production concurrency of 7: the runner batches every ready agent step
   *  (`runner.ts`), so without it the writer's revision and the eight reviewers would run in one
   *  batch and the reviewers would read `script.md` while it was being rewritten. On round 1 `revise`
   *  is bypassed by its own `when`, and a bypassed dependency counts as satisfied, so the edge costs
   *  the first round nothing. */
  const reviewer = (id: (typeof REVIEWERS)[number], inputs: string[]): AgentStep => ({
    kind: "agent", id, dependsOn: ["draft", "revise"], promptFile: `${id}.md`, schemaFile: `${id}.schema.json`, model: "medium",
    allowedTools: ["Read", "Glob", "Grep"], context: "fresh", inputs, timeoutMs: 30 * MIN,
  });

  const canonReview = (id: StepId, dependsOn: StepId[], promptFile: string, inputs: string[]): AgentStep => ({
    kind: "agent", id, dependsOn, promptFile, schemaFile: "canon-review.schema.json", model: "medium",
    allowedTools: ["Read", "Glob", "Grep"], context: "fresh", inputs, timeoutMs: 30 * MIN,
  });

  const ledger = (id: StepId, reviewId: StepId, pass: "outline" | "script"): ScriptStep => ({
    kind: "script", id, dependsOn: [reviewId], outputs: [canonLedger], timeoutMs: 15_000,
    argv: (ctx) => [...py("canon-ledger.py", "--pass", pass, "--run", ctx.runId, "--rows", JSON.stringify(verdictField(ctx.results[reviewId], "deviations") ?? []))()],
  });

  const fixAgent = (id: StepId, promptFile: string, model: string, allowedTools: string[], outputs: string[]): NestedAgentStep =>
    ({ kind: "agent", id, promptFile, model, allowedTools, context: "fresh", outputs, timeoutMs: 30 * MIN });

  const imageAudit = (n: 1 | 2 | 3, dependsOn: StepId[], when?: (ctx: RunContext) => boolean): AgentStep => ({
    kind: "agent", id: `image-audit-${n}`, dependsOn, promptFile: "image-audit.md", schemaFile: "image-audit.schema.json", model: "medium",
    allowedTools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"], context: "fresh", inputs: [visualStyle, prompts], outputs: [prompts],
    timeoutMs: 30 * MIN, idleTimeoutMs: 30 * MIN, ...(when ? { when } : {}),
  });
  const auditFailed = (n: 1 | 2 | 3) => (ctx: RunContext): boolean => {
    const v = ctx.results[`image-audit-${n}`];
    return v !== undefined && !verdictPass(v);
  };

  const steps: Step[] = [
    // ── write phase ──────────────────────────────────────────────────────────────────────────
    {
      kind: "guard", id: "previous-episode",
      // Rule 1.3: episode N+1 does not start until episode N's canon update is committed. The
      // previous episode's run logs say whether it finished; an episode with no logs at all is
      // from the archive that predates the engine, and a production id has no predecessor.
      check: async (ctx) => {
        const id = parseEpisodeId(ctx.episodeId);
        if (id.kind !== "aired" || id.episode === 1) return { pass: true, message: "no previous episode to wait for" };
        const prev = formatAired(id.season, id.episode - 1);
        const dir = path.join(ctx.showRoot, productionDir, prev, "runs");
        if (!(await isDir(dir))) return { pass: true, message: `${prev} has no run logs (archive)` };
        for (const f of await readdir(dir)) {
          if (!f.endsWith(".jsonl")) continue;
          const st = deriveRunState(await new EventLog(path.join(dir, f)).read());
          if (st.finished && st.status === "completed") return { pass: true, message: `${prev} completed in run ${st.runId}` };
        }
        return { pass: false, message: `${prev} has not completed its canon update (rule 1.3); finish it first` };
      },
    },
    {
      kind: "guard", id: "bible-ready", dependsOn: ["previous-episode"],
      // Inventory F-01: nothing else checks that the bible exists, and a declared input that is
      // absent hashes null and the step runs against nothing. The list is the pipeline's own —
      // every bible file a step below declares — so an author who deletes one in month three gets
      // this message rather than an outline written against nothing. The season file is governed
      // by the same `season` the canon spine above uses, so the guard can never demand a file the
      // `outline` step would not have declared. Sections prompts read by name are bible-check's
      // (tools/), not this guard's.
      //
      // **It also refuses a show that has no cast index** (F7 of the 2026-10-31 whole-branch
      // review). `refs-ready` is the late guard — it runs after `write-commit` — and `missingRefs`
      // reports nothing at all until an outline exists, so a show that has not been migrated onto
      // `Canon/cast.json` would spend the outline agent, two human gates, the draft loop and the
      // panel's eight before meeting a refusal the engine could make two steps in. The sentence is
      // `noCastIndexLine`'s, which is the probe's own, so the remedy is one command wherever it is
      // met. An index that is present and malformed throws out of `loadCastIndex` and the runner
      // records `guard threw: …`: a file somebody has to look at is not a file to build over.
      check: async (ctx) => {
        const missing = await missingBibleFiles(ctx.showRoot, show, season);
        if (missing.length > 0) return { pass: false, message: `BIBLE_INCOMPLETE: ${missing.join(", ")}` };
        if ((await loadCastIndex(ctx.showRoot, show)) === undefined) {
          return { pass: false, message: noCastIndexLine(castIndex) };
        }
        return { pass: true, message: "bible complete" };
      },
    } satisfies GuardStep,
    {
      kind: "guard", id: "premise", dependsOn: ["bible-ready"], inputs: [premise],
      check: async (ctx) => {
        let text: string;
        try { text = await readFile(path.join(ctx.showRoot, premise), "utf8"); } catch { text = ""; }
        if (text.trim() === "") return { pass: false, message: `NEEDS_IDEA: write ${premise}` };
        return { pass: true, message: text.trim() };
      },
    } satisfies GuardStep,
    {
      kind: "agent", id: "outline", dependsOn: ["premise"], promptFile: "outline.md", model: "writer",
      allowedTools: ["Read", "Write", "Glob", "Grep"], context: "fresh", timeoutMs: 30 * MIN,
      inputs: [premise, ...canonSpine, `${episodesDir}/_TEMPLATE/outline.md`], outputs: [outline],
    },
    {
      kind: "guard", id: "hand-edits-outline", dependsOn: ["outline"],
      check: async (ctx) => ({ pass: true, message: JSON.stringify({ handEdited: await handEdits(ctx, [outline]) }) }),
    },
    canonReview("canon-review-outline", ["hand-edits-outline"], "canon-review-outline.md", [outline, premise, lockedBeats, ...canonSpine]),
    ledger("canon-ledger-outline", "canon-review-outline", "outline"),
    {
      kind: "guard", id: "outline-fix-gate", dependsOn: ["canon-review-outline"],
      // Always passes (F-04): "no" routes to the revise loop; a failing guard would skip the gate.
      check: (ctx) => ({ pass: true, message: verdictPass(ctx.results["canon-review-outline"]) ? "yes" : "no" }),
    },
    {
      kind: "loop", id: "outline-revise", dependsOn: ["outline-fix-gate"], when: (ctx) => ctx.results["outline-fix-gate"] === "no",
      until: "OUTLINE_FIXED", maxIterations: 2, inputs: [outline], outputs: [outline],
      body: { kind: "agent", id: "outline-revise-body", promptFile: "outline-revise.md", model: "writer", allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"], context: "shared", idleTimeoutMs: 15 * MIN },
    },
    {
      // Every gate of this pipeline carries a `purpose`: the standing sentence the console prints
      // under "what the gate is about", the same wording for every show (`GateStep.purpose`,
      // engine/src/steps.ts, Ryan's ruling of 2026-11-06). It is not the per-run message, which is
      // the show's own `.gate.md` prompt rendered against the run.
      kind: "gate", id: "outline-gate", dependsOn: ["outline-revise", "canon-ledger-outline"], messageFile: "outline-gate.gate.md", maxAttempts: 10,
      purpose: "The outline is written and reviewed. Approve it to let the writer draft the script scene by scene; reject with notes to have it revised. Nothing is drafted yet, so this is the cheapest place to change the story.",
      onReject: fixAgent("outline-gate-fix", "outline-gate.reject.md", "writer", ["Read", "Edit", "Write", "Glob", "Grep"], [outline]),
      rerunOnReject: ["hand-edits-outline"],
    },
    {
      kind: "loop", id: "draft", dependsOn: ["outline-gate"], until: "DRAFT_COMPLETE", maxIterations: 15,
      inputs: [outline, castIndex, `${canonDir}/style-guide.md`, `${canonDir}/story-craft.md`], outputs: [script],
      body: { kind: "agent", id: "draft-body", promptFile: "draft.md", model: "writer", allowedTools: ["Read", "Write", "Edit", "Glob", "Grep"], context: "fresh", idleTimeoutMs: 15 * MIN },
      // Spec §6.7: progress derived from disk — scene headers written against beats planned.
      progress: async (ctx) => {
        const count = async (rel: string, re: RegExp) => { try { return (await readFile(path.join(ctx.showRoot, rel), "utf8")).split("\n").filter((l) => re.test(l)).length; } catch { return 0; } };
        return { done: await count(script, /^## /), total: await count(outline, /^### Beat \d+/), unit: "scenes" };
      },
    } satisfies LoopStep,
    {
      kind: "guard", id: "hand-edits-script", dependsOn: ["draft"],
      check: async (ctx) => ({ pass: true, message: JSON.stringify({ handEdited: await handEdits(ctx, [script, outline]) }) }),
    },
    {
      // One fresh writer call per round, and the round's order is why it is declared here rather
      // than after the panel: `orderSteps` prefers declaration order among ready steps, so this is
      // what puts the revision between the reset and the reviewers on every restarted pass —
      // hand-edits-script → revise → the panel's eight → panel. On round 1 there is no `panel_round`
      // in the log, `when` is false, and the step is bypassed, which is the round-1 case the old
      // `review-gate` guard's "yes"/"no" message used to express (inventory J-17).
      //
      // `context: "fresh"` and no loop (Plan J, ruling 4). The shared session it used to run in is
      // the measured convergence failure (J-21): on the s02e01 run two of its three iterations made
      // **zero** tool calls in under 400 ms each, moved the session's cost not at all, burned the
      // cap and failed the step — and one fresh iteration after the operator's Resume finished the
      // work in six tool calls. The panel is the arbiter now, so the writer needs no sentinel: a
      // revision that did not land is caught by the next round's verdicts.
      //
      // **`revise.md` must read the verdicts as `{{prior.<id>}}` and not as `{{results.<id>}}`.**
      // This step now runs *before* the reviewers in the round, and the reset that preceded it
      // deleted their results from `ctx.results` (`state.ts`'s step_reset, inventory J-14), so a
      // `{{results.tone-check}}` in that prompt is a hole and the step fails to render. The verdicts
      // are in the log's `panel_round`, which is what `{{prior.*}}` reads. The engine repository's
      // template and the instance's copy are both Plan J's to change (Tasks 2 and 5), and until the
      // instance's copy is changed a round 2 in production fails here.
      //
      // **`when` asks whether the panel's *latest* record is red, not whether any round ever was**
      // (the whole-branch review of 2026-10-15). The two differ on the rejection path: the script
      // gate's reset closure takes in this step, so after a red round, a green round and a hand
      // `Reject`, "has any round ever been red" is still true and the writer would run against
      // round 1's verdicts — issues the panel has since judged resolved — with the showrunner's
      // note rendered nowhere. `panelIsRed` is `roundExtras`' own resolution of which of the
      // panel's two records is later, so the `when` and the `{{prior.*}}`/`{{round.*}}` the step
      // would render cannot disagree about it.
      kind: "agent", id: "revise", dependsOn: ["hand-edits-script"],
      when: (ctx) => panelIsRed(ctx.events),
      promptFile: "revise.md", model: "writer", allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"],
      context: "fresh", inputs: [script, `${canonDir}/style-guide.md`], outputs: [script],
      timeoutMs: 60 * MIN, idleTimeoutMs: 15 * MIN,
    } satisfies AgentStep,
    canonReview("canon-review-script", ["hand-edits-script", "revise"], "canon-review-script.md", [script, outline, premise, lockedBeats, ...canonSpine]),
    ledger("canon-ledger-script", "canon-review-script", "script"),
    reviewer("tone-check", [`${canonDir}/style-guide.md`, script]),
    reviewer("flow-check", [`${canonDir}/episode-formula.md`, `${canonDir}/style-guide.md`, script, outline]),
    reviewer("character-check", [script, outline, castIndex, `${canonDir}/world-overview.md`, `${canonDir}/style-guide.md`]),
    reviewer("structure-check", [`${canonDir}/story-craft.md`, `${canonDir}/episode-formula.md`, outline, script]),
    reviewer("environment-check", [script, outline, `${canonDir}/technology.md`]),
    reviewer("repetition-check", [`${canonDir}/style-guide.md`, script]),
    reviewer("dialogue-check", [script, outline, castIndex, `${canonDir}/style-guide.md`]),
    {
      // The script gate opens only on a green panel (Ryan's ruling of 2026-10-15). Every round the
      // eight verdicts are read here: all pass and the panel completes, so `script-gate` is reached;
      // one fails and the round's eleven steps and this step are reset, and the pass runs the revision
      // and the panel again. There is no cap — the weekly quota is the only stop, and the operator's
      // Resume continues the loop.
      //
      // `resets` is the closure the script gate's own `rerunOnReject` already produced on a human
      // rejection (inventory J-01, measured as exactly ten before dialogue-check joined the panel
      // in the 2026-12-12 spec), written out here plus this step,
      // because a round is a decision about which work to repeat rather than a consequence of the
      // dependency graph. `canon-ledger-script` re-runs safely: the ledger dedupes on
      // (where, deviation), which its own script says in the same words.
      kind: "panel", id: "panel", dependsOn: ["canon-review-script", ...REVIEWERS],
      reviewers: ["canon-review-script", ...REVIEWERS],
      resets: ["hand-edits-script", "revise", "canon-review-script", "canon-ledger-script", ...REVIEWERS, "panel"],
    } satisfies PanelStep,
    {
      kind: "gate", id: "script-gate", dependsOn: ["panel", "canon-ledger-script"], messageFile: "script-gate.gate.md", maxAttempts: 10,
      purpose: "The script is drafted and the review panel is green. Read it as the listener will hear it; edit it in place, or reject with notes. Approval sends it to casting and synthesis.",
      onReject: fixAgent("script-gate-fix", "script-gate.reject.md", "writer", ["Read", "Edit", "Write", "Glob", "Grep"], [script]),
      rerunOnReject: ["hand-edits-script", ...REVIEWERS],
    },
    {
      kind: "agent", id: "publish-copy", dependsOn: ["script-gate"], promptFile: "publish-copy.md", model: "medium",
      allowedTools: ["Read", "Write"], context: "fresh", timeoutMs: 10 * MIN, inputs: [script, publishingGuide], outputs: [publishJson],
    },
    commit("write-commit", ["script-gate", "publish-copy"], `${episodeId}: outline + script (write phase)`, [ep, runsDir]),

    // ── assets phase ─────────────────────────────────────────────────────────────────────────
    {
      kind: "guard", id: "refs-ready", dependsOn: ["write-commit"],
      check: async (ctx) => {
        const missing = await missingRefs(ctx.showRoot, ctx.episodeId, show);
        return missing.length === 0 ? { pass: true, message: "all references present" } : { pass: false, message: `NEEDS_REFS: ${missing.join("; ")}` };
      },
    },
    {
      kind: "agent", id: "tts-script", dependsOn: ["refs-ready"], promptFile: "tts-script.md", model: "large",
      allowedTools: ["Read", "Write", "Glob", "Grep"], context: "fresh", timeoutMs: 90 * MIN, idleTimeoutMs: 30 * MIN,
      inputs: [castIndex, voiceRegistry, script, outline], outputs: [ttsScript],
    },
    { kind: "script", id: "validate-manifest", dependsOn: ["tts-script"], argv: py("validate-manifest.py"), inputs: [ttsScript, voiceRegistry], timeoutMs: MIN },
    {
      kind: "gate", id: "casting-gate", dependsOn: ["validate-manifest"], messageFile: "casting-gate.gate.md", maxAttempts: 10,
      purpose: "Every new speaking character has candidate voice takes. Pick one per character; the pick is written into the TTS manifest. Reject to have the takes redesigned.",
      onReject: fixAgent("casting-gate-fix", "casting-gate.reject.md", "medium", ["Read", "Edit", "Write", "Glob", "Grep"], [ttsScript]),
      rerunOnReject: ["validate-manifest"],
    },
    {
      // `derived` names what the sweep deletes on a return (spec 2026-12-11 §3.4): every segment
      // and the manifest, so `tts-generate.py`'s skip-if-exists is scoped to resuming within one
      // attempt and can never serve a segment rendered from before the return. No hand-made audio
      // exists, so nothing is spared. `qc-credits.json` is the truncation-QC spend ledger: it
      // resets on a return (final review I6, 2026-12-12), so a backward move re-arms the cap.
      kind: "script", id: "tts-generate", dependsOn: ["casting-gate"], argv: py("tts-generate.py"), inputs: [ttsScript], outputs: [manifest], timeoutMs: 3 * HOUR,
      derived: async () => [`${prod}/audio/segments`, manifest, `${prod}/audio/qc-credits.json`],
    },
    { kind: "script", id: "truncation-qc", dependsOn: ["tts-generate"], argv: py("truncation-qc.py"), inputs: [ttsScript, manifest], outputs: [ttsScript, manifest], timeoutMs: 30 * MIN },
    { kind: "script", id: "pace-qc", dependsOn: ["truncation-qc"], argv: py("pace-qc.py"), inputs: [ttsScript, manifest], outputs: [ttsScript, manifest], timeoutMs: HOUR },
    { kind: "script", id: "breath-qc", dependsOn: ["pace-qc"], argv: py("breath-qc.py"), inputs: [ttsScript, manifest], outputs: [ttsScript, manifest], timeoutMs: 10 * MIN },
    { kind: "script", id: "audio-mix", dependsOn: ["breath-qc"], argv: py("audio-mix.py"), inputs: [manifest], outputs: [mix], timeoutMs: 10 * MIN, derived: async () => [mix] },
    {
      kind: "gate", id: "audio-gate", dependsOn: ["audio-mix"], messageFile: "audio-gate.gate.md", maxAttempts: 5,
      purpose: "The episode is synthesised and mixed. Listen end to end. Approve to go on to the images; reject with notes naming the lines or voices to resynthesise.",
      onReject: fixAgent("audio-gate-fix", "audio-gate.reject.md", "medium", ["Read", "Edit", "Write", "Glob", "Grep", "Bash"], [ttsScript]),
      rerunOnReject: ["tts-generate"],
    },
    // ── the image stage ──────────────────────────────────────────────────────────────────────
    // Spec 2026-11-04 §4 (docs/specs/2026-11-04-the-establishing-shot-design.md), in order: the
    // director, the lint, one renderer, the audit loop, the sheet, one gate, the guard, the sheet
    // as approved. `visual-direction` writes one establishing shot per scene header of the script
    // (§2.1) and the engine authors no character shot of its own; `shot-list-check` reads the
    // script against the shot list (§2.5) and its report-only tag drives the same two-step fix
    // loop the lint it replaced drove (`SHOTS_BAD` → the fix agent → a second check that fails
    // the run). Every shot of every type is rendered by nano-banana (§3.2), which is why there is
    // one renderer step and one gate: the gate that approved the first paid shots before more
    // were spent is retired, because every shot is a paid shot now.
    //
    // `showrunner-images` sits **after** the gate because the gate is what creates its demand: a
    // rejection note saying the showrunner will make a shot himself sets that shot's `source` to
    // `showrunner` (§4.1), and the guard then holds the run until his PNG is on disk (§2.4).
    // Before the gate there is nothing for it to wait on, and a run would park on a missing file
    // the showrunner had not yet been asked for.
    {
      // Rule 1.1: the Vision module takes the approved mix as an input, so the ordering cannot be
      // lost by editing a dependency list — the mix is declared here as well as depended on.
      kind: "agent", id: "visual-direction", dependsOn: ["audio-gate"], promptFile: "visual-direction.md", model: "medium",
      allowedTools: ["Read", "Write", "Glob", "Grep"], context: "fresh", timeoutMs: 30 * MIN,
      inputs: [visualStyle, castIndex, script, outline, mix], outputs: [prompts],
    },
    // The script is an input of both lint steps: the lint reads its scene headers, so a script
    // edited between two attempts must miss the cache (an undeclared input never enters the hash).
    { kind: "script", id: "shot-list-check", dependsOn: ["visual-direction"], argv: py("shot-list-check.py", "--report-only"), inputs: [script, prompts, castIndex], timeoutMs: MIN },
    {
      kind: "agent", id: "visual-direction-fix", dependsOn: ["shot-list-check"], when: (ctx) => String(ctx.results["shot-list-check"] ?? "").startsWith("SHOTS_BAD"),
      promptFile: "visual-direction-fix.md", model: "medium", allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"], context: "fresh", timeoutMs: 15 * MIN,
      inputs: [prompts, castIndex], outputs: [prompts],
    },
    {
      kind: "script", id: "shot-list-check-final", dependsOn: ["visual-direction-fix"], when: (ctx) => String(ctx.results["shot-list-check"] ?? "").startsWith("SHOTS_BAD"),
      argv: py("shot-list-check.py"), inputs: [script, prompts, castIndex], timeoutMs: MIN,
    },
    // The three renderer steps opt out of the step cache (spec 2026-11-04 §4): the renderer skips
    // a shot whose PNG is on disk, and the PNGs are declared as nobody's outputs, so a cached
    // completion on an unchanged shot list would leave a PNG the audit deleted unrendered.
    // The renderers' `derived` is the generated PNGs only (`generatedShotFiles`): a shot the
    // showrunner made himself survives a return untouched and remains an option (spec 2026-12-11
    // §2 item 4, his ruling of 2026-12-11).
    { kind: "script", id: "nano-banana-generate", dependsOn: ["shot-list-check-final"], argv: py("nano-banana-generate.py"), inputs: [prompts, castIndex], cache: "never", timeoutMs: 3 * HOUR, derived: generatedShotFiles },
    imageAudit(1, ["nano-banana-generate"]),
    // Each re-roll is a paid call, and the renderer skips a shot whose PNG is on disk, so a
    // regenerate step renders exactly the shots whose PNGs the audit deleted. Two re-roll rounds
    // is the cap, which spec 2026-11-04 §4 keeps unchanged.
    { kind: "script", id: "image-regenerate-1", dependsOn: ["image-audit-1"], when: auditFailed(1), argv: py("nano-banana-generate.py"), inputs: [prompts, castIndex], cache: "never", timeoutMs: 3 * HOUR, derived: generatedShotFiles },
    imageAudit(2, ["image-regenerate-1"], auditFailed(1)),
    { kind: "script", id: "image-regenerate-2", dependsOn: ["image-audit-2"], when: auditFailed(2), argv: py("nano-banana-generate.py"), inputs: [prompts, castIndex], cache: "never", timeoutMs: 3 * HOUR, derived: generatedShotFiles },
    imageAudit(3, ["image-regenerate-2"], auditFailed(2)),
    {
      kind: "guard", id: "image-audit-verdict", dependsOn: ["image-audit-3"],
      check: (ctx) => {
        const last = ctx.results["image-audit-3"] ?? ctx.results["image-audit-2"] ?? ctx.results["image-audit-1"];
        const summary = String(verdictField(last, "summary") ?? "");
        return verdictPass(last)
          ? { pass: true, message: summary }
          : { pass: false, message: `images still failing after 3 audits: ${summary} — resume the run and reset image-audit-1 to start the audit again, or fix the named shots by hand` };
      },
    },
    { kind: "script", id: "image-sheet", dependsOn: ["image-audit-verdict"], argv: py("image-sheet.py"), inputs: [prompts], outputs: [imageSheet], timeoutMs: MIN, derived: async () => [imageSheet] },
    {
      // The one image gate (§4.1). A rejection note names shots: the fix agent folds a note into
      // that shot's brief and deletes its PNG, adds a character shot the showrunner asked for, or
      // marks a shot as one he will make himself. `rerunOnReject` names the renderer alone, and
      // the reset takes its whole dependency closure, so the audit loop, the sheet and this gate
      // all run again on the regenerated set.
      kind: "gate", id: "image-gate", dependsOn: ["image-sheet"], messageFile: "image-gate.gate.md", maxAttempts: 5,
      purpose: "One establishing shot per scene, rendered and audited. Approve, or reject with notes naming shots to re-render, shots to add to a scene, or shots you will make yourself.",
      onReject: fixAgent("image-gate-fix", "image-gate.reject.md", "medium", ["Read", "Edit", "Write", "Glob", "Grep", "Bash"], [prompts]),
      rerunOnReject: ["nano-banana-generate"],
    },
    {
      kind: "guard", id: "showrunner-images", dependsOn: ["image-gate"],
      check: async (ctx) => {
        const missing = await missingShowrunnerImages(ctx.showRoot, ctx.episodeId, show);
        return missing.length === 0 ? { pass: true, message: "every showrunner-made shot is on disk" } : { pass: false, message: `NEEDS_IMAGES: drop in ${missing.join(", ")} under ${prod}/images/ and resume` };
      },
    },
    // `registry-append` sat here, between the image gate and the final sheet, and copied every
    // approved character still into that character's folder under the casting pile. It is gone
    // (spec 2026-10-31 §1.2b): a character folder holds a sheet, one reference and at most three
    // gallery images, the gallery is a list in the cast index rather than whatever the step had
    // dropped on disk, and the step was the thing that grew the folders past the cap.
    { kind: "script", id: "image-sheet-final", dependsOn: ["showrunner-images"], argv: py("image-sheet.py"), inputs: [prompts], outputs: [imageSheet], timeoutMs: MIN, derived: async () => [imageSheet] },
    commit("assets-commit", ["audio-gate", "image-sheet-final"], `${episodeId}: assets — manifest, shot list, image sheet, casting pile (assets phase)`,
      [ttsScript, prompts, imageSheet, castingPileDir, castIndex, runsDir]),

    // ── assemble phase ───────────────────────────────────────────────────────────────────────
    {
      kind: "guard", id: "nas-mounted", dependsOn: ["assets-commit"],
      // Checked before the render so a finalize cannot fail after a four-hour render.
      check: async () => (await isDir(show.output.nasRoot)) ? { pass: true, message: `NAS at ${show.output.nasRoot}` } : { pass: false, message: `mount the NAS at ${show.output.nasRoot} and resume` },
    },
    { kind: "script", id: "build-timeline", dependsOn: ["nas-mounted"], argv: py("build-timeline.py"), inputs: [manifest, ttsScript, prompts, script, mix], outputs: [timeline], timeoutMs: 5 * MIN },
    {
      // Wrapped rather than spawned directly, because Remotion with `--log=error` printed nothing
      // for the ten to forty minutes it ran and the run view could show no evidence of life.
      // `render-video.py` spawns Remotion itself and turns its frame counter into `::progress`
      // lines, so the render directory, the composition id, the output path and the episode id
      // all travel in argv — the episode id as the positional argument. REMOTION_EPISODE is not
      // in argv: `render-video.py` puts it in the Remotion child's *environment* (`:179`), which
      // is where Remotion reads it from. The step keeps the executor's default cwd (the show
      // root), which is what the scripts' convention requires of every Python step.
      kind: "script", id: "render", dependsOn: ["build-timeline"], timeoutMs: 4 * HOUR,
      argv: (ctx) => py("render-video.py", "--render-dir", renderDir, "--composition", compositionId,
        "--out", path.join(ctx.showRoot, video))(),
      inputs: [timeline], outputs: [video],
    },
    { kind: "script", id: "master", dependsOn: ["render"], argv: py("master-video.py"), inputs: [video], outputs: [mastered], timeoutMs: 15 * MIN },
    {
      kind: "gate", id: "final-gate", dependsOn: ["master"], messageFile: "final-gate.gate.md", maxAttempts: 2,
      purpose: "The episode is rendered and mastered, with its logline. Watch it. Approve to produce the publish kit and start the canon update; reject with notes.",
      onReject: fixAgent("final-gate-fix", "final-gate.reject.md", "medium", ["Read", "Edit", "Write", "Glob", "Grep"], [prompts, publishJson]),
      rerunOnReject: ["build-timeline"],
    },
    { kind: "script", id: "finalize", dependsOn: ["final-gate"], argv: py("finalize-video.py"), inputs: [mastered], timeoutMs: 20 * MIN },
    { kind: "script", id: "publish-kit", dependsOn: ["finalize"], argv: py("publish-kit.py"), inputs: [manifest, ttsScript, script, publishJson], outputs: [`${prod}/publish/upload.md`, `${prod}/publish/captions.srt`], timeoutMs: MIN },
    // The paths are the files this phase leaves changed and the show keeps: publish.json and
    // prompts.json because final-gate's fix agent edits exactly those two and no later commit
    // step stages them, and not the timeline, which is derived and which the show git-ignores
    // (git-commit.py skips an ignored path, but naming one here would only ever be noise).
    commit("assemble-commit", ["finalize", "publish-kit"], `${episodeId}: assembled + finalized — publish kit (assemble phase)`,
      [publishJson, prompts, `${prod}/publish`, runsDir]),

    // ── canon phase (rule 1.2: after the publish kit) ────────────────────────────────────────
    { kind: "script", id: "canon-baseline", dependsOn: ["assemble-commit"], argv: py("canon-diff.py"), timeoutMs: 15_000 },
    {
      kind: "guard", id: "canon-clean", dependsOn: ["canon-baseline"],
      check: (ctx) => ctx.results["canon-baseline"] === "NO_CHANGES"
        ? { pass: true, message: "canon tree is clean" }
        : { pass: false, message: `${canonDir}/ has uncommitted changes (${String(ctx.results["canon-baseline"])}); commit or revert them, then resume` },
    },
    {
      kind: "agent", id: "propose", dependsOn: ["canon-clean"], promptFile: "propose.md", model: "medium",
      allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"], context: "fresh", timeoutMs: 30 * MIN,
      inputs: [script, outline, `${canonDir}/continuity-ledger.md`, `${canonDir}/timeline.md`, canonLedger],
      outputs: [`${canonDir}/continuity-ledger.md`, `${canonDir}/timeline.md`, canonLedger],
    },
    { kind: "script", id: "canon-diff", dependsOn: ["propose"], argv: py("canon-diff.py"), outputs: [`${prod}/canon-diff.patch`], timeoutMs: 15_000 },
    {
      kind: "gate", id: "canon-gate", dependsOn: ["canon-diff"], when: (ctx) => ctx.results["canon-diff"] !== "NO_CHANGES", messageFile: "canon-gate.gate.md", maxAttempts: 10,
      purpose: "The librarian has proposed the canon edits the finished episode requires. Approve to commit them, which completes the run and lets the next episode start; reject with notes to redo the edits.",
      onReject: fixAgent("canon-gate-fix", "canon-gate.reject.md", "medium", ["Read", "Edit", "Write", "Glob", "Grep"], [canonLedger]),
      rerunOnReject: ["canon-diff"],
    },
    commit("canon-commit", ["canon-gate"], `canon: absorb ${episodeId} (canon phase)`, [canonDir, canonLedger, runsDir]),
  ];

  return { name: EPISODE_PIPELINE_NAME, steps };
}
