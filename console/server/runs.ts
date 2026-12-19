import path from "node:path";
import { watch, type FSWatcher } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import {
  BIBLE_FILES, BYPASS_REASON, EPISODE_STAGE_MAP, EventLog, RUN_ID, bibleFilePipeline, bibleLogDir,
  deriveRunState, deriveStage, describePipeline,
  episodePipeline, latestRunId, listEpisodeIds, parseEpisodeId, pipelineHash, roundExtras,
  type Event, type Needs, type RunState, type StepDescription,
} from "@showrunner/engine";
import { buildVars } from "@showrunner/tools";
import type { EpisodeRow, RunStatus, RunView, SetupRunView, SseMessage, StepRow } from "../shared/types.js";
import { episodeTitle, idleEpisodeRow, readNeeds } from "./episodes.js";
import { readLock } from "./workers.js";
import { readLockFile } from "../worker/lock.js";
import { bibleEntry, checkSetupRunId, listSetupRuns, setupLockPath, setupLogPath } from "../worker/setup.js";
import type { ShowContext } from "./show.js";

/** How long a run with no live lock and nothing in flight may go without an event before it is
 *  reported crashed. A worker beats its lock every five seconds, so a minute of silence is
 *  twelve missed beats: the process is gone. */
const STALE_MS = 60_000;

/** How often the store re-lists the show's episodes to find runs directories that appeared after
 *  it started watching. `fs.watch` cannot watch a directory that does not exist yet, and the
 *  first run of a new episode creates `Production/<id>/runs/` as its first act. */
const DEFAULT_POLL_MS = 2_000;

/** How many lines of a crashed run's `<runId>.worker.log` the run view carries. Enough for the
 *  frames of a rejected `run()`'s stack that name the engine's own modules, short enough that the
 *  Run page's crashed status does not become a wall of text. */
const WORKER_LOG_TAIL_LINES = 20;

/** One log as the store holds it: every event parsed so far, the byte offset to resume reading
 *  from, and the last read failure if there was one. The offset is the whole point — a run log
 *  grows by thousands of lines, and a console that re-read it on every change notification would
 *  spend the run re-parsing it.
 *
 *  `lastError` exists because the alternative is worse than an error. A log the store cannot
 *  parse past byte N leaves the cached events at their last good state and the offset where it
 *  was, so every projection of that run — its Board row, its step rail, its progress — is frozen
 *  at the bad byte while the status still reads from the lock. Carrying the failure forward is
 *  what lets both surfaces say so instead of showing stale truth confidently. */
interface CachedLog { events: Event[]; offset: number; lastError?: string }

/** The one seam the store has: how often the directory poll runs. Production takes the default. */
export interface RunStoreOptions { pollMs?: number }

/** Whether `p` is a directory. */
async function isDir(p: string): Promise<boolean> {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

/** The events logged for one step since that step's most recent `step_started`, in log order.
 *  A step that was reset and ran again, or a loop resumed after a crash, has two attempts in one
 *  log; only the latest one describes what is happening, so a rate or an iteration flag computed
 *  over both would describe a run that no longer exists. Exported for the gate view, whose
 *  warnings have the same latest-window-only rule (`server/gates.ts`). */
export function sinceLastStart(events: Event[], stepId: string): Event[] {
  let from = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e && e.stepId === stepId && e.kind === "step_started") from = i;
  }
  const out: Event[] = [];
  for (let i = from + 1; i < events.length; i++) {
    const e = events[i];
    if (e && e.stepId === stepId) out.push(e);
  }
  return out;
}

interface Sample { at: number; done: number; total: number; unit: string; message?: string }

/** The step's progress, with a rate and an ETA when the log supports one.
 *
 *  The rate is measured over the last two **distinct** `done` values, collapsing a run of
 *  samples that report the same count to the first of them — the moment that count was first
 *  observed. A loop that emits one `step_progress` per iteration reports the same `done` several
 *  times while the scene it is on is unfinished; measuring over the last two samples instead
 *  would divide a count that did not change by the seconds since it last did not change, which
 *  understates the rate the longer the step has been stuck. Three samples at 20 s (1 scene),
 *  24 s (1) and 40 s (2) are one scene in the twenty seconds from the first to the third.
 *
 *  No rate is reported when fewer than two distinct counts exist or when their timestamps are
 *  equal — the engine emits a loop's `step_progress` immediately after its `loop_iteration`, so
 *  a zero interval is ordinary, not a malformed log — and no ETA when the rate is not positive,
 *  since a count that went backwards would otherwise give an ETA in the past. */
function progressOf(stepEvents: Event[]): StepRow["progress"] | undefined {
  const samples: Sample[] = [];
  for (const e of stepEvents) {
    if (e.kind !== "step_progress") continue;
    const at = Date.parse(e.ts);
    const done = Number(e.payload["done"]);
    const total = Number(e.payload["total"]);
    if (!Number.isFinite(at) || !Number.isFinite(done)) continue;
    const message = e.payload["message"];
    samples.push({
      at, done, total: Number.isFinite(total) ? total : NaN, unit: String(e.payload["unit"] ?? ""),
      ...(typeof message === "string" ? { message } : {}),
    });
  }
  const last = samples[samples.length - 1];
  if (last === undefined) return undefined;
  const progress: NonNullable<StepRow["progress"]> = {
    done: last.done, total: Number.isFinite(last.total) ? last.total : 0, unit: last.unit,
    ...(last.message !== undefined ? { message: last.message } : {}),
  };

  const distinct: Sample[] = [];
  for (const s of samples) {
    const prev = distinct[distinct.length - 1];
    if (prev === undefined || prev.done !== s.done) distinct.push(s);
  }
  const b = distinct[distinct.length - 1];
  const a = distinct[distinct.length - 2];
  if (a === undefined || b === undefined) return progress;
  const seconds = (b.at - a.at) / 1000;
  if (seconds <= 0) return progress;
  const rate = (b.done - a.done) / seconds;
  if (!Number.isFinite(rate)) return progress;
  progress.ratePerSec = rate;
  if (rate > 0 && Number.isFinite(last.total)) progress.etaSec = Math.max(0, (last.total - last.done) / rate);
  return progress;
}

/** The flag a running loop carries, or none. Every `loop_iteration` since the loop's last
 *  `step_started` is read, not only the last one: an iteration that called no tool did nothing
 *  and an iteration that errored failed, and either is worth the operator's attention for as
 *  long as the loop is still going — a draft loop that burned iteration 2 on nothing is the
 *  shape of a loop that is about to exhaust its cap, whatever iteration 3 did.
 *  An error takes precedence: a loop that both failed an iteration and wasted one is first of
 *  all failing. */
function loopFlag(stepEvents: Event[]): StepRow["flag"] | undefined {
  let flag: StepRow["flag"] | undefined;
  for (const e of stepEvents) {
    if (e.kind !== "loop_iteration") continue;
    const error = e.payload["error"];
    if (error !== undefined && error !== null && error !== "") return "failed-iteration";
    if (e.payload["toolCalls"] === 0) flag = "did-nothing";
  }
  return flag;
}

/** Which iteration a running loop is on and the cap it is counting towards — the **last**
 *  `loop_iteration` since the loop's last `step_started`, or none for a step that has had none.
 *
 *  The last one and not the count of them, because the engine's own number is on the event
 *  (`engine/src/runner.ts` emits `{ iteration, max }` per iteration) and counting the events here
 *  would be a second, weaker way of knowing: a resumed loop starts its count at `done + 1` from
 *  the events it reads back, and a console that counted rows would disagree with the engine about
 *  which iteration is running the moment a run was resumed.
 *
 *  This is the number the situation line's "(iteration 3 of 15)" is, and it is not the step's
 *  `progress`: the draft loop reports "2/12 scenes" against a cap of fifteen iterations
 *  (`StepRow.iteration`'s doc comment, `shared/types.ts`). Both are drawn, because one says how
 *  much work is done and the other how close the loop is to exhausting its attempts. */
function loopIteration(stepEvents: Event[]): StepRow["iteration"] | undefined {
  let found: StepRow["iteration"] | undefined;
  for (const e of stepEvents) {
    if (e.kind !== "loop_iteration") continue;
    const n = e.payload["iteration"];
    const max = e.payload["max"];
    if (typeof n === "number" && typeof max === "number") found = { n, max };
  }
  return found;
}

/** Which round of the review panel a run is on and what the write phase has cost, or undefined for
 *  a run whose panel has written no `panel_round`.
 *
 *  **The arithmetic is the engine's, reused and not repeated.** `roundExtras`
 *  (`engine/src/agent-step.ts`) is the function the agent executor and the gate-message renderer
 *  both read a round through, and its doc comment asks any console or test that wants the same
 *  reading of a log to call it rather than write a second one. So this wrapper adds exactly one
 *  thing: the console's own rule about when there is a round to report at all. The alternative was
 *  a second implementation of "a `panel_round` records the round that failed, so the run is on the
 *  one after it, unless a green completion came later" — and the number the console draws has to be
 *  the number the gate's message prints, which is `roundExtras`'.
 *
 *  **The rule: a round is reported whenever the panel wrote either of its two records.** Those are a
 *  `panel_round`, written for a round that came back red, and the panel's own `step_completed`,
 *  written for the round that came back green — the same two `roundExtras` reads, which is why the
 *  test below names both rather than only the red one. **Which is why the detection is `roundExtras`'
 *  `found` and not a predicate here:** this function used to spell the two records out a second time,
 *  so the shape of a panel's green completion was written in two files that had to change together
 *  and said so in neither (the whole-branch review of 2026-10-15). **A green round 1 is therefore reported**
 *  (Ryan's ruling, 2026-10-15): the gate's rendered message says "The panel is green after 1
 *  round(s) ($6.0660 of review and revision)", and a gate head printing nothing beside a message
 *  printing that would be the page contradicting itself about a figure the showrunner is approving.
 *  Whether a *situation line* says "round 1" is a different question, settled where the sentence is
 *  written (`roundLabel`, `src/projections.ts`) and not by withholding the fact here.
 *
 *  What is still absent is a round for a run whose panel has written nothing at all — a round in
 *  flight before its first verdicts are in, and every run of every pipeline with no panel in it. For
 *  those there is no round record to read and `roundExtras`' `{ n: 1, costUsd: 0 }` would be a
 *  figure the log never carried, which is the one thing a console must not put on a screen.
 *
 *  Exported so `gateView` (`server/gates.ts`) reads the round the same way the Run view and the
 *  Board's rows do; a gate head and a situation line disagreeing about which round a run is on
 *  would be worse than neither saying it. */
export function roundOf(events: readonly Event[]): RunView["round"] | undefined {
  const { found, round } = roundExtras(events);
  return found ? round : undefined;
}

/** Every step of the pipeline definition as a row, in pipeline order, overlaid with the log.
 *  The rows come from the definition and not from the log, which is what makes the run view a
 *  picture of the whole episode rather than of the part that has happened: a step the log never
 *  mentions is `pending`, and the operator can see what is still ahead.
 *
 *  A step id the log names and the definition does not gets a row of its own at the end, with
 *  the kind the log recorded. The episode pipeline's runner logs every nested step under its
 *  top-level step's id, so this is defensive rather than load-bearing — but a log whose steps
 *  silently vanished from the view would be the worst possible way to find out that a pipeline
 *  had been renamed under a run. */
function projectSteps(descriptions: StepDescription[], events: Event[]): StepRow[] {
  const rows = new Map<string, StepRow>();
  for (const d of descriptions) rows.set(d.id, { id: d.id, kind: d.kind, status: "pending" });

  for (const e of events) {
    const id = e.stepId;
    if (id === undefined) continue;
    let row = rows.get(id);
    if (row === undefined) {
      const kind = e.payload["kind"];
      row = { id, kind: typeof kind === "string" ? kind : "unknown", status: "pending" };
      rows.set(id, row);
    }
    switch (e.kind) {
      case "step_started":
        row.status = "running";
        row.startedAt = e.ts;
        delete row.endedAt; delete row.error; delete row.result; delete row.toolCalls; delete row.progress; delete row.flag;
        delete row.iteration; delete row.note; delete row.waitingUntil;
        break;
      case "step_waiting":
        // Plan I: the agent executor hit a Claude plan usage limit and the worker is sleeping
        // until the reset, its lock's heartbeat running. The step is waiting on something that is
        // not a person, which is why the reason is carried as well as the status — "waiting" alone
        // reads as a gate. `startedAt` is left where it was, so the Run page and the rail keep
        // counting the time this step has cost, and no `endedAt` is set: the step has not ended,
        // it is asleep inside one executor call and will be re-run from here.
        row.status = "waiting";
        row.note = String(e.payload["reason"] ?? "");
        if (typeof e.payload["resetsAt"] === "string") row.waitingUntil = e.payload["resetsAt"];
        break;
      case "agent_query":
        // The retry after a usage-limit wait: the sleep is over and the executor is querying
        // again, for as long as the step's own timeout allows — 447 s in the measured case. The
        // wait ends here, not at the step's terminal event, or the Board row, the Run altitude,
        // every rail row, the Bible panel and the tab title would all go on asserting a sleep
        // through a query that is doing work (and the tab would print a reset time in the past).
        //
        // The first attempt's agent_query precedes step_waiting, so the note's presence is what
        // makes this the retry. It is also why the case is guarded rather than unconditional: a
        // gate's fix agent writes agent_query against a row whose status is `waiting` for an
        // entirely different reason, and that row carries no note.
        if (row.note !== undefined) { row.status = "running"; delete row.note; delete row.waitingUntil; }
        break;
      case "step_completed":
      case "step_cached": {
        row.status = "completed";
        row.endedAt = e.ts;
        if ("result" in e.payload) row.result = e.payload["result"];
        const toolCalls = e.payload["toolCalls"];
        if (typeof toolCalls === "number") row.toolCalls = toolCalls;
        // The wait is over, whichever way it ended: the executor re-runs the step after its sleep
        // and that attempt lands here or on `step_failed`. A row left carrying "waiting for the
        // usage limit to reset at 7:50pm" beside a green status would be the console asserting
        // something that stopped being true when this event was written.
        delete row.note; delete row.waitingUntil;
        break;
      }
      case "step_failed":
        row.status = "failed";
        row.endedAt = e.ts;
        row.error = String(e.payload["error"] ?? "");
        delete row.note; delete row.waitingUntil;
        break;
      case "step_skipped":
        // The same event kind for two different outcomes: a step its own `when` turned off was
        // bypassed and its dependents still ran; one a broken dependency took out was skipped.
        row.status = e.payload["reason"] === BYPASS_REASON ? "bypassed" : "skipped";
        row.endedAt = e.ts;
        break;
      case "step_reset":
        row.status = "pending";
        delete row.endedAt; delete row.error; delete row.result; delete row.toolCalls; delete row.progress; delete row.flag;
        delete row.iteration; delete row.note; delete row.waitingUntil;
        break;
      case "gate_opened":
        row.status = "waiting";
        break;
      case "gate_answered":
        if (e.payload["approved"] === true) { row.status = "completed"; row.endedAt = e.ts; }
        // A rejected gate is running again, not answered: the runner re-executes it, which runs
        // its fix agent and reopens it at the next attempt.
        else { row.status = "running"; delete row.endedAt; }
        break;
      case "gate_returned":
        // The showrunner left this gate by "go back" (spec 2026-12-09 §3.4): it is pending again,
        // not answered, and reopens once the work upstream of it is redone. The target's row is
        // handled by the events that reopen it — its own `gate_returned` reaches it through this
        // same loop only when `revise` is false, which is the case below.
        row.status = "pending";
        delete row.endedAt; delete row.error; delete row.result;
        if (e.payload["revise"] !== true && typeof e.payload["to"] === "string") {
          const target = rows.get(e.payload["to"]);
          if (target !== undefined) { target.status = "pending"; delete target.endedAt; delete target.result; }
        }
        break;
      default:
        break;
    }
  }

  // Progress and the loop flag are computed for every running step rather than only for the
  // run's `position`: `position` is the last step to have started, and Plan E's Task 9 lets two
  // steps run at once, at which point the earlier of them would silently lose its progress bar.
  //
  // A step asleep on a usage limit counts as running here (`note` is set, which only
  // `step_waiting` does — a gate's waiting row has none). The measured case is a revise loop that
  // hit the limit on iteration 1 of 3, and a step that lost its "1/12 scenes" and its
  // `did-nothing` flag for the hours of the wait would be hiding what the run had got through
  // before it stopped — the one thing the operator wants to know before deciding to wait it out.
  for (const row of rows.values()) {
    if (row.status !== "running" && row.note === undefined) continue;
    const stepEvents = sinceLastStart(events, row.id);
    const progress = progressOf(stepEvents);
    if (progress !== undefined) row.progress = progress;
    const flag = loopFlag(stepEvents);
    if (flag !== undefined) row.flag = flag;
    const iteration = loopIteration(stepEvents);
    if (iteration !== undefined) row.iteration = iteration;
  }
  return [...rows.values()];
}

/** What the console reports for a run. Six states, read in this order, because every later check
 *  is weaker evidence than the one before it:
 *
 *  1. `run_finished` in the log — "completed" or "failed". The log is the authority on a finish,
 *     and it must be read before the lock: between the runner appending `run_finished` and the
 *     worker's `finally` removing the lock, a completed run still has a live lock.
 *  2. An open gate — "waiting". Read before anything about the lock, because a run parked at a
 *     gate has no lock at all: the worker released it and exited, which is the normal resting
 *     state of an episode awaiting the showrunner and not a crash.
 *  3. A live lock — "running". A process is holding this run right now, and that is the only
 *     thing that means a run is running. **A worker sleeping out a usage limit is one of these**
 *     (Plan I): it holds the lock and beats it every five seconds while the reset comes, so the
 *     run is running and the step that is asleep says so itself through its `note` — this ladder
 *     is deliberately not given a seventh state for it, because there is no move to offer and a
 *     run that would come back from the wait on its own must not read as one that has stopped.
 *  4. An empty log and no lock — "none". A run that was launched and has not written yet: the
 *     worker takes the lock and appends `run_started` within milliseconds of being spawned, and
 *     for that moment there is nothing on disk to read. Reporting it as a crash would make every
 *     launch flash red.
 *  5. A step in flight, with no live lock — "crashed", whether the lock is stale or gone.
 *     **There is no honest state in which a step is in flight and no live worker holds the run.**
 *     One worker owns one run: it takes the lock before `run()` and removes it in `finally`, and
 *     the runner writes a terminal event for every step it finishes. So a log whose last word on
 *     a step is `step_started`, beside a lock that nothing holds or no lock at all, is one of
 *     exactly two things — a worker that was killed (the lock is still there, its pid dead) or a
 *     `run()` that rejected (the `finally` took the lock with it, and only `<runId>.worker.log`
 *     says why). Both are crashes, and the Board has to say so: the operator's move is Continue,
 *     which replays the open step, and a run mislabelled "running" offers no move at all and
 *     waits forever on a process that is gone.
 *  6. Nothing in flight and no live lock — "running" if the log was written to within the last
 *     minute, else "crashed". This is the narrow window where a lock write has not landed yet or
 *     a reader raced it; a minute of silence is twelve missed heartbeats. */
export function deriveRunStatus(state: RunState, lock: { alive: boolean } | undefined, eventCount: number, now = Date.now()): RunStatus {
  if (state.finished) return state.status === "completed" ? "completed" : "failed";
  if (state.openGate) return "waiting";
  if (lock?.alive === true) return "running";
  if (eventCount === 0 && lock === undefined) return "none";
  const inFlight = state.position !== undefined || Object.values(state.steps).some((s) => s === "running");
  if (inFlight) return "crashed";
  const last = state.lastEventAt !== undefined ? Date.parse(state.lastEventAt) : NaN;
  return Number.isFinite(last) && now - last < STALE_MS ? "running" : "crashed";
}

/** The run log's own account of which pipeline it ran, set beside the pipeline the console built
 *  for the same episode just now. The name, the hash and the engine version are reported as the
 *  log wrote them, never as the current code would; `hashNow` is the current code's hash, and
 *  `changed` is the two of them differing — which is the answer to "why does this run have steps
 *  the code does not". A log that recorded no hash has nothing to compare, so `changed` is false
 *  rather than a mismatch invented from an absent value. */
function pipelineOf(name: string, started: Event | undefined, hashNow: string): RunView["pipeline"] {
  const payload = started?.payload ?? {};
  const logged = payload["pipeline"];
  const hash = payload["pipelineHash"];
  const engineVersion = payload["engineVersion"];
  return {
    name: typeof logged === "string" && logged !== "" ? logged : name,
    ...(typeof hash === "string" ? { hash } : {}),
    ...(typeof engineVersion === "string" ? { engineVersion } : {}),
    hashNow,
    changed: typeof hash === "string" && hash !== hashNow,
  };
}

/** The last few lines of a crashed run's `<runId>.worker.log`, or undefined when the file is not
 *  there. Blank lines are dropped and the tail is taken from the end, so a run that was continued
 *  three times shows the most recent worker's account rather than the first one's.
 *
 *  Read only for a crashed run (`RunStore.#project`), because that is the one status whose
 *  explanation is not in the run log: a rejected `run()` removes its lock in the `finally`, which
 *  leaves the console with a step stuck at `running`, no worker to report, and this file. */
async function workerExitOf(workerLog: string, lines = WORKER_LOG_TAIL_LINES): Promise<string | undefined> {
  let text: string;
  try { text = await readFile(workerLog, "utf8"); } catch { return undefined; }
  const kept = text.split("\n").filter((line) => line.trim() !== "").slice(-lines);
  return kept.length === 0 ? undefined : kept.join("\n");
}

/** The step whose failure the run stopped at, if one is still failed. Read from the last
 *  `step_failed` whose step the state still reports as failed, so a failure that a later
 *  `run_resumed` swept away is not reported as the run's current problem. */
function failedOf(events: Event[], state: RunState): { stepId: string; error: string } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (!e || e.kind !== "step_failed" || e.stepId === undefined) continue;
    if (state.steps[e.stepId] !== "failed") continue;
    return { stepId: e.stepId, error: String(e.payload["error"] ?? "") };
  }
  return undefined;
}

/** The step that is asleep waiting out a Claude plan usage limit, if one is — the Board's row
 *  needs the sentence and the reset time, and the row has no steps on it.
 *
 *  **Read off the projected rows and not off the events**, because the rows already answer the
 *  only hard question: `projectSteps` clears `note` when the retry's `agent_query` starts and on
 *  every terminal event for the step, so a row whose status is `waiting` *and* which carries a note
 *  is a wait that is still being slept. A gate's
 *  waiting row carries no note and is passed over, which is what keeps one status serving both
 *  waits (`StepRow`'s doc comment). The twin of `failedOf`, which answers the same shape of
 *  question — "is this still the run's current problem?" — from the engine's state. */
function waitingOf(steps: StepRow[]): StepRow | undefined {
  return steps.find((s) => s.status === "waiting" && s.note !== undefined && s.note !== "");
}

/** Every run log of **one** show, tailed by byte offset, projected into the views the console
 *  draws, and announced on one channel.
 *
 *  The store writes nothing and owns nothing. It reads logs that detached workers append to, and
 *  the only thing it knows that a log does not is whether a process is holding the run — which
 *  it reads from the lock beside the log. A console that believed it owned a run would be a
 *  console that could kill one by restarting.
 *
 *  **One store per registered show, not one store that knows about several.** The server builds
 *  the map in `server/main.ts` and the show middleware hands a request the store for its own show,
 *  which is why every key inside here — `#logs`, `#tails`, `#watchers` — stays keyed as it was,
 *  on the episode id and the run id alone. Two shows each holding an `s02e01` sit in two stores
 *  with two `#watchers` maps, so neither can take the other's watcher entry; had one store served
 *  both shows, every one of these five maps would have needed a show segment and a single missed
 *  one would have been two shows sharing a tail.
 *
 *  What the show key *is* needed for is the channel: every notice this store publishes carries
 *  `show: this.#ctx.key`, because the SSE channel is one stream across every registered show and a
 *  client watching one Board must be able to ignore another show's heartbeat (ruling H-12). */
export class RunStore {
  readonly #ctx: ShowContext;
  readonly #pollMs: number;
  readonly #logs = new Map<string, CachedLog>();
  /** One promise chain per log, so two change notifications for one file cannot both read from
   *  the same offset and append the same events twice. */
  readonly #tails = new Map<string, Promise<void>>();
  readonly #watchers = new Map<string, FSWatcher>();
  /** One watcher per bible file whose `Production/setup/<key>/runs/` directory exists. Kept apart
   *  from `#watchers` because the two key spaces are different — an episode id there, a bible key
   *  here — and a single map would let one show's `world-overview` and an episode called
   *  `world-overview` take each other's entry. (No episode id can be a bible key, so this is
   *  belt and braces; the maps are separate so that the reasoning does not have to be repeated.) */
  readonly #setupWatchers = new Map<string, FSWatcher>();
  readonly #subscribers = new Set<(m: SseMessage) => void>();
  #episodeIds: string[] = [];
  #poll: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(ctx: ShowContext, opts: RunStoreOptions = {}) {
    this.#ctx = ctx;
    this.#pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  }

  /** The events of one run, tailing the log first so the answer includes everything on disk at
   *  the moment of the call, with the byte offset they were read to — and `lastError` when the
   *  tail could not be read past that offset, so a caller projecting these events knows they are
   *  a prefix of the log rather than the whole of it. */
  async get(episodeId: string, runId: string): Promise<{ events: Event[]; offset: number; lastError?: string }> {
    const key = this.#key(episodeId, runId);
    await this.#tailAndPublish(episodeId, runId);
    const cached = this.#logs.get(key) ?? { events: [], offset: 0 };
    return {
      events: [...cached.events], offset: cached.offset,
      ...(cached.lastError !== undefined ? { lastError: cached.lastError } : {}),
    };
  }

  /** Starts watching every runs directory the show has — the episodes' and the bible's — and polls
   *  for ones that appear later. Called once before the server listens. */
  async watch(): Promise<void> {
    this.#episodeIds = await listEpisodeIds(this.#ctx.showRoot, this.#ctx.show);
    for (const id of this.#episodeIds) await this.#watchEpisode(id);
    // The thirteen interviewable bible files. Almost none of their directories exist on a new
    // show, and `fs.watch` cannot watch a directory that is not there, so the poll below attaches
    // the rest: a bible run creates `Production/setup/<key>/runs/` as its first act, exactly as an
    // episode's first run creates `Production/<id>/runs/`.
    for (const entry of BIBLE_FILES) {
      if (entry.mode !== "scaffold") await this.#watchSetup(entry.key);
    }
    this.#poll = setInterval(() => { void this.#rescan(); }, this.#pollMs);
    // The HTTP server keeps the process alive; this timer must not, or a console whose server
    // has closed would hang on exit.
    this.#poll.unref();
  }

  /** Adds a listener for every message the store publishes. Returns the function that removes
   *  it, which is what an SSE handler calls when its client disconnects. */
  subscribe(fn: (m: SseMessage) => void): () => void {
    this.#subscribers.add(fn);
    return () => { this.#subscribers.delete(fn); };
  }

  /** Tells every subscriber that the editor wrote one of a run's artifacts: the Gate page refetches
   *  the pane that shows it, and an editor open on the same file in another tab learns the hash
   *  it holds is stale. Published by the file route and by nothing else — the engine's own writes
   *  reach the pages as `run` messages, through the log. */
  publishFile(episodeId: string, runId: string, showRelative: string, hash: string): void {
    this.#publish({ type: "file", show: this.#ctx.key, episodeId, runId, path: showRelative, hash });
  }

  /** One run at the middle altitude: the pipeline's steps overlaid with the log, what is in
   *  flight, what is open, and the status. */
  async view(episodeId: string, runId: string): Promise<RunView> {
    return (await this.#project(episodeId, runId)).view;
  }

  /** One row of the Board: the episode's title and needs joined to the state of its latest run.
   *  An episode with no runs never builds a pipeline or reads a log. */
  async episodeRow(episodeId: string): Promise<EpisodeRow> {
    parseEpisodeId(episodeId);
    const runId = await latestRunId(this.#ctx.showRoot, episodeId, this.#ctx.productionDir);
    if (runId === undefined) return idleEpisodeRow(this.#ctx, episodeId);
    const { view, needs } = await this.#project(episodeId, runId);
    const row: EpisodeRow = {
      id: episodeId,
      title: await episodeTitle(this.#ctx, episodeId),
      stage: view.stage,
      status: view.status,
      runId,
      needs: needs.detail,
    };
    // The Board's row carries the gate's identity and age but not its message: the message is
    // several paragraphs of rendered prose, and twenty of them is the Board's whole payload.
    if (view.openGate) row.openGate = { stepId: view.openGate.stepId, attempt: view.openGate.attempt, openedAt: view.openGate.openedAt };
    if (view.failed) row.failed = view.failed;
    // The step in flight, for the Board's situation line: "A worker is on it. `draft` for 12m 05s"
    // (`runSituation`, `src/projections.ts`). The row carries no step rows, so this is as far as the
    // Board's sentence can go — the iteration and the progress clauses are the Run view's, which
    // has them — and without it every working row would read "a step is in flight", which is true
    // of all of them and tells the reader nothing.
    if (view.position) row.position = view.position;
    // Which round of the review panel the run is on, for the same sentence: "A worker is on it.
    // `tone-check` for 2m 10s (round 3)". Without it a Board watching a panel loop for an hour
    // would draw the same three step ids going round and round with nothing to say the run was
    // making progress rather than repeating itself.
    if (view.round) row.round = view.round;
    // A run asleep until a usage limit resets reads `running`, because a worker is holding it and
    // beating its lock — so the sentence is the only thing that tells the Board and the tab title
    // that the minutes passing are a wait and not work (Plan I).
    const waiting = waitingOf(view.steps);
    if (waiting?.note !== undefined) {
      row.waitingNote = waiting.note;
      if (waiting.waitingUntil !== undefined) row.waitingUntil = waiting.waitingUntil;
    }
    if (view.lastEventAt !== undefined) row.lastEventAt = view.lastEventAt;
    if (view.worker) row.worker = view.worker;
    // A row whose log could not be read to its end is a row that has stopped moving: everything
    // above is derived from the bytes before the bad one, and the Board says so rather than
    // showing a frozen row as a current one.
    if (view.logError !== undefined) row.logError = view.logError;
    return row;
  }

  /** The events of one bible run, tailing its log first so the answer includes everything on disk
   *  at the moment of the call, with the byte offset they were read to. The twin of `get` for the
   *  reserved setup id, which `get` cannot serve: its `#key` validates the episode id and `setup`
   *  is deliberately not one. */
  async setupGet(key: string, runId: string): Promise<{ events: Event[]; offset: number; lastError?: string }> {
    const cacheKey = this.#setupKey(key, runId);
    await this.#tailAndPublishSetup(key, runId);
    const cached = this.#logs.get(cacheKey) ?? { events: [], offset: 0 };
    return {
      events: [...cached.events], offset: cached.offset,
      ...(cached.lastError !== undefined ? { lastError: cached.lastError } : {}),
    };
  }

  /** One bible run as the Bible page draws it: the file's own pipeline described, overlaid with
   *  its log.
   *
   *  **A projection of `bibleFilePipeline` and not of the episode's.** A bible file's pipeline is
   *  `write` then `gate` for an interviewed file and the gate alone for a default one; the episode
   *  projection would have described this run as a sixty-eight-step episode with every step
   *  pending, and `#project` cannot be reached for it in any case — it builds `episodePipeline`
   *  and calls `parseEpisodeId`, both of which throw on the reserved id (inventory §4.3).
   *
   *  The status comes from `deriveRunStatus`, the same six-rule ladder the Board's rows use, read
   *  against the lock beside this run's own log — which is what "crashed" means here as there: a
   *  step in flight with no live worker holding the run, or a minute of silence. The pipeline is
   *  built per call with the current clock, because only its name and its steps' ids and kinds are
   *  read from it: `describePipeline` renders no prompt, so the `vars` a prompt would render are
   *  not load-bearing here — the worker builds its own from the same function. */
  async setupView(key: string, runId: string): Promise<SetupRunView> {
    const entry = bibleEntry(key);
    const { events, offset } = await this.setupGet(key, runId);
    const state = deriveRunState(events);
    const pipeline = bibleFilePipeline({
      entry,
      vars: buildVars(this.#ctx.showRoot, entry, new Date(), this.#ctx.productionDir),
      productionDir: this.#ctx.productionDir,
    });
    const lock = await readLockFile(setupLockPath(this.#ctx.showRoot, key, runId, this.#ctx.productionDir));
    const described = describePipeline(pipeline).steps;
    // The gate's own rejection cap, carried so the page stops holding it as a literal. It is read
    // off the description rather than from a constant here because this view and the setup worker
    // build the pipeline from the same factory with the same entry, so the number reported is the
    // number the author's next rejection will actually be counted against. Absent for a gate that
    // declares no cap, which `describePipeline` reports by omitting the field.
    const maxAttempts = described.find((step) => step.id === "gate")?.maxAttempts;
    const view: SetupRunView = {
      runId,
      // The cast is safe and narrowing: `deriveRunStatus` returns one of six values and
      // `SetupRunView["status"]` is exactly those six — `RunStatus`' seventh, "archived", comes
      // from an episode's `archive.json` marker, which `idleEpisodeRow` reads and this ladder
      // never produces. A bible file has no archive marker and never will.
      status: deriveRunStatus(state, lock, events.length) as SetupRunView["status"],
      steps: projectSteps(described, events).map((row) => ({
        id: row.id, status: row.status,
        ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
        // The `write` step is an agent step with a twenty-minute timeout, so it is as able to hit
        // a usage limit as an episode's outline step is. Carried here because the author watching
        // "the writer is working" is the reader with the least context for an unexplained hour.
        ...(row.note !== undefined ? { note: row.note } : {}),
      })),
      offset,
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    };
    if (state.openGate !== undefined) view.gate = { attempt: state.openGate.attempt, message: state.openGate.message };
    const failed = failedOf(events, state);
    if (failed !== undefined) view.error = `${failed.stepId} failed: ${failed.error}`;
    return view;
  }

  /** Stops every watcher and the poll, and drops every subscriber. The runs the store was
   *  watching are unaffected: they belong to their workers. */
  close(): void {
    this.#closed = true;
    if (this.#poll !== undefined) { clearInterval(this.#poll); this.#poll = undefined; }
    for (const w of [...this.#watchers.values(), ...this.#setupWatchers.values()]) { try { w.close(); } catch { /* already closed */ } }
    this.#watchers.clear();
    this.#setupWatchers.clear();
    this.#subscribers.clear();
  }

  /** The cache key of one episode run, with both ids validated first. `checkSetupRunId` is the
   *  console's one run-id refusal and is called here rather than re-worded: the message is wire
   *  protocol (`bibleRefusal` matches `/^invalid run id /` to answer 400), so a second spelling of
   *  it becomes a 500. */
  #key(episodeId: string, runId: string): string {
    parseEpisodeId(episodeId);
    checkSetupRunId(runId);
    return `${episodeId}/${runId}`;
  }

  #logPath(episodeId: string, runId: string): string {
    return EventLog.logPath(this.#ctx.showRoot, episodeId, runId, this.#ctx.productionDir);
  }

  /** The cache key of one bible run, with both ids validated first — the bible key against
   *  `BIBLE_FILES` and the run id against the engine's alphabet, which is the fence spec §4.4 asks
   *  for applied once, here, for every setup log the store touches.
   *
   *  Three segments where an episode's key (`#key`) has two, and the first of them is the reserved
   *  id `setup`, which `parseEpisodeId` refuses: so a bible run and an episode run can never
   *  collide in `#logs` or `#tails`, and the two key spaces need no further separation. */
  #setupKey(key: string, runId: string): string {
    bibleEntry(key);
    checkSetupRunId(runId);
    return `setup/${key}/${runId}`;
  }

  #setupLogPath(key: string, runId: string): string {
    return setupLogPath(this.#ctx.showRoot, key, runId, this.#ctx.productionDir);
  }

  #setupDir(key: string): string {
    return bibleLogDir(this.#ctx.showRoot, key, this.#ctx.productionDir);
  }

  #publish(message: SseMessage): void {
    if (this.#closed) return;
    for (const fn of this.#subscribers) {
      try { fn(message); } catch { /* a subscriber's failure is its own */ }
    }
  }

  /** The run view and the episode's needs from one pass: `episodeRow` wants both, and reading
   *  the needs twice would scan the same reference files twice per row. */
  async #project(episodeId: string, runId: string): Promise<{ view: RunView; needs: { flags: Needs; detail: EpisodeRow["needs"] } }> {
    const { events, offset, lastError } = await this.get(episodeId, runId);
    const state = deriveRunState(events);
    const needs = await readNeeds(this.#ctx, episodeId);
    // Built per episode, never cached across them: every step's inputs and outputs, every
    // script step's argv and the canon spine's season file are the episode's own, so one
    // pipeline reused for a second episode would describe the first one's files.
    const pipeline = episodePipeline({ show: this.#ctx.show, episodeId, engineRoot: this.#ctx.engineRoot });
    const description = describePipeline(pipeline);
    const lock = await readLock(this.#ctx, episodeId, runId);
    const started = events.find((e) => e.kind === "run_started");
    let finished: Event | undefined;
    for (const e of events) if (e.kind === "run_finished") finished = e;

    const status = deriveRunStatus(state, lock, events.length);
    const view: RunView = {
      episodeId,
      runId,
      status,
      stage: deriveStage(state, EPISODE_STAGE_MAP, needs.flags),
      steps: projectSteps(description.steps, events),
      pipeline: pipelineOf(description.name, started, pipelineHash(pipeline)),
      offset,
    };
    if (lastError !== undefined) view.logError = lastError;
    // Only for a crash: the file exists for every segment, and reading it for a run that is
    // working would put a worker's last line on a page whose status already says more than it.
    if (status === "crashed") {
      const exit = await workerExitOf(this.#logPath(episodeId, runId).replace(/\.jsonl$/, ".worker.log"));
      if (exit !== undefined) view.workerExit = exit;
    }
    if (started !== undefined) view.startedAt = started.ts;
    if (finished !== undefined) view.finishedAt = finished.ts;
    if (state.lastEventAt !== undefined) view.lastEventAt = state.lastEventAt;
    // The position carries no progress of its own: the progress belongs to the step's row, where
    // the client draws it, and two copies of it would be two things to keep in agreement.
    if (state.position !== undefined) view.position = { stepId: state.position.stepId, startedAt: state.position.startedAt };
    // Which round of the review panel the run is on. Derived from the events and not from the step
    // rows, because a round is a thing that *happened* some number of times and the rows carry only
    // where each step ended up: `tone-check` on round 3 and `tone-check` on round 1 are the same
    // row (`RunView.round`, `shared/types.ts`).
    const round = roundOf(events);
    if (round !== undefined) view.round = round;
    if (state.openGate !== undefined) view.openGate = { ...state.openGate };
    const failed = failedOf(events, state);
    if (failed !== undefined) view.failed = failed;
    if (lock !== undefined) view.worker = { pid: lock.pid, heartbeatAt: lock.heartbeatAt, alive: lock.alive, groups: lock.groups };
    return { view, needs };
  }

  /** Reads whatever has been appended to one log since the store last read it, and says how many
   *  events arrived. **One implementation for both ladders** — an episode's runs and a bible
   *  file's — taking the cache key and the log it belongs to, because the cases below are the only
   *  hard part and maintaining them twice meant maintaining four freeze-and-report messages. The
   *  two wrappers under it compose their own key and address.
   *
   *  Three cases, all of them `EventLog.readFrom`'s:
   *
   *  - the writer appended whole lines: they are parsed and appended to the cache, and the
   *    offset advances past the last newline;
   *  - the writer is mid-line: `readFrom` returns no events and the same offset, leaving the
   *    partial line to be read whole on the next notification;
   *  - the file is shorter than the offset: it was truncated or replaced under the store, so the
   *    returned offset moves backwards. That is the only signal a reader gets, and the cached
   *    events describe bytes that no longer exist, so the log is re-read from the start rather
   *    than appended to. A log the store already holds is never otherwise re-read from zero:
   *    doing so on a change notification would double every event in the cache and announce a
   *    change to a run that had not changed.
   *
   *  And one case that is not `readFrom`'s: a read that throws, which is a malformed line
   *  (`EventLog.readFrom`'s "malformed JSON after byte N") or a failure of the read itself. The
   *  offset does not advance and the cached events stay at their last good state — the same
   *  freeze as before — but the failure is recorded against the log, so `RunView.logError` and
   *  `EpisodeRow.logError` can say which run stopped being readable and where. The strictness is
   *  kept deliberately: a malformed line is skipped by nobody, because an event the store
   *  silently dropped would be a projection that is wrong rather than frozen. */
  async #tailOnceAt(cacheKey: string, log: EventLog): Promise<number> {
    const cached = this.#logs.get(cacheKey) ?? { events: [], offset: 0 };
    let next: { events: Event[]; offset: number };
    try {
      next = await log.readFrom(cached.offset);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#logs.set(cacheKey, {
        events: cached.events, offset: cached.offset,
        lastError: `this run's log could not be read past byte ${cached.offset}: ${message}`,
      });
      return 0;
    }
    if (next.offset < cached.offset) {
      let fresh: { events: Event[]; offset: number };
      try {
        fresh = await log.readFrom(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.#logs.set(cacheKey, { events: [], offset: 0, lastError: `this run's log could not be read past byte 0: ${message}` });
        return 0;
      }
      this.#logs.set(cacheKey, { events: fresh.events, offset: fresh.offset });
      return fresh.events.length;
    }
    if (next.events.length === 0) {
      this.#logs.set(cacheKey, { events: cached.events, offset: next.offset });
      return 0;
    }
    this.#logs.set(cacheKey, { events: [...cached.events, ...next.events], offset: next.offset });
    return next.events.length;
  }

  /** One episode run's tail: `#tailOnceAt` at that run's cache key and log path. */
  #tailOnce(episodeId: string, runId: string): Promise<number> {
    return this.#tailOnceAt(this.#key(episodeId, runId), new EventLog(this.#logPath(episodeId, runId)));
  }

  /** Tails one log and, if anything arrived, says so on the channel. The message carries the new
   *  offset and nothing else: a client that holds a view asks for the events between its offset
   *  and this one, so one notification costs one small message however many events landed. */
  #tailAndPublish(episodeId: string, runId: string): Promise<void> {
    const key = this.#key(episodeId, runId);
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const next = previous.then(async () => {
      const added = await this.#tailOnce(episodeId, runId);
      if (added > 0) this.#publish({ type: "run", show: this.#ctx.key, episodeId, runId, offset: this.#logs.get(key)?.offset ?? 0 });
    }).catch(() => undefined);
    this.#tails.set(key, next);
    return next;
  }

  /** One bible run's tail: `#tailOnceAt` at that run's cache key and log path.
   *
   *  **The three cases, the cache, the offsets and the freeze-and-report are not reimplemented
   *  here** — they are `#tailOnceAt`'s, the same code an episode's tail runs. Only the log's
   *  address and the key differ, which is what these two wrappers are. The doc comment above
   *  `#tailOnceAt` said that before it was true. */
  #tailOnceSetup(key: string, runId: string): Promise<number> {
    return this.#tailOnceAt(this.#setupKey(key, runId), new EventLog(this.#setupLogPath(key, runId)));
  }

  /** Tails one bible run's log and, if anything arrived, says so on the channel as
   *  `{type: "setup", show, key, runId, offset}`.
   *
   *  **Only on growth**, like the episode notice: the message carries the new offset and nothing
   *  else, so one notification costs one small message however many events landed and the client
   *  asks for the bytes between its offset and this one. The show key is on it because the channel
   *  is one stream across every registered show (ruling H-12), and the bible key because a client
   *  watching `world-overview` must be able to ignore `series-arc`'s writer. */
  #tailAndPublishSetup(key: string, runId: string): Promise<void> {
    const cacheKey = this.#setupKey(key, runId);
    const previous = this.#tails.get(cacheKey) ?? Promise.resolve();
    const next = previous.then(async () => {
      const added = await this.#tailOnceSetup(key, runId);
      if (added > 0) this.#publish({ type: "setup", show: this.#ctx.key, key, runId, offset: this.#logs.get(cacheKey)?.offset ?? 0 });
    }).catch(() => undefined);
    this.#tails.set(cacheKey, next);
    return next;
  }

  /** Attaches one watcher to one bible file's runs directory, and tails what is already in it. A
   *  directory that does not exist is left to the poll — which is the ordinary case: a show's
   *  thirteen setup directories are created one at a time, by the first run of each file. */
  async #watchSetup(key: string): Promise<void> {
    if (this.#closed || this.#setupWatchers.has(key)) return;
    const dir = this.#setupDir(key);
    if (!(await isDir(dir))) return;
    let watcher: FSWatcher;
    try { watcher = watch(dir, (_eventType, filename) => { this.#onSetupChange(key, filename); }); }
    catch { return; }
    watcher.on("error", () => { try { watcher.close(); } catch { /* already closed */ } this.#setupWatchers.delete(key); });
    this.#setupWatchers.set(key, watcher);
    await this.#rescanSetupDir(key);
  }

  /** One change inside a bible file's runs directory. A `*.jsonl` whose stem is a run id is
   *  tailed; an undefined filename (which some platforms and editors produce) re-reads the
   *  directory; and a lock appearing or disappearing is a run starting or stopping — nothing new
   *  to read, but the file's state turns on it, so the notice goes out with the offset the store
   *  already holds. */
  #onSetupChange(key: string, filename: string | null): void {
    if (this.#closed) return;
    if (filename === null || filename === "") { void this.#rescanSetupDir(key); return; }
    if (filename.endsWith(".jsonl")) {
      const runId = filename.slice(0, -".jsonl".length);
      if (RUN_ID.test(runId)) void this.#tailAndPublishSetup(key, runId);
      return;
    }
    if (filename.endsWith(".lock")) {
      const runId = filename.slice(0, -".lock".length);
      if (RUN_ID.test(runId)) {
        this.#publish({ type: "setup", show: this.#ctx.key, key, runId, offset: this.#logs.get(this.#setupKey(key, runId))?.offset ?? 0 });
      }
    }
  }

  /** Tails the logs in one bible file's runs directory: its latest run, and any run the store is
   *  already caching. The same two-of-them rule the episode directories use, and for the same
   *  reason — the latest run is the only log anything will ever append to, and older ones are
   *  finished and inert. */
  async #rescanSetupDir(key: string): Promise<void> {
    let runIds: string[];
    try { runIds = await listSetupRuns(this.#ctx.showRoot, key, this.#ctx.productionDir); } catch { return; }
    const latest = runIds[runIds.length - 1];
    for (const runId of runIds) {
      if (runId === latest || this.#logs.has(this.#setupKey(key, runId))) await this.#tailAndPublishSetup(key, runId);
    }
  }

  /** Attaches one watcher to one episode's runs directory, and tails what is already in it. A
   *  directory that does not exist is left to the poll. */
  async #watchEpisode(episodeId: string): Promise<void> {
    if (this.#closed || this.#watchers.has(episodeId)) return;
    const dir = path.join(this.#ctx.showRoot, this.#ctx.productionDir, episodeId, "runs");
    if (!(await isDir(dir))) return;
    let watcher: FSWatcher;
    try { watcher = watch(dir, (_eventType, filename) => { this.#onChange(episodeId, filename); }); }
    catch { return; }
    // A watched directory that is renamed or removed errors the watcher; forgetting it lets the
    // poll re-attach if the directory comes back, which is what a restored backup looks like.
    watcher.on("error", () => { try { watcher.close(); } catch { /* already closed */ } this.#watchers.delete(episodeId); });
    this.#watchers.set(episodeId, watcher);
    await this.#rescanDir(episodeId, dir);
  }

  /** One change inside a runs directory. `fs.watch` on macOS names the file; an undefined name
   *  (which other platforms and some editors produce) says only that something changed, so the
   *  whole directory is re-read. */
  #onChange(episodeId: string, filename: string | null): void {
    if (this.#closed) return;
    if (filename === null || filename === "") {
      const dir = path.join(this.#ctx.showRoot, this.#ctx.productionDir, episodeId, "runs");
      void this.#rescanDir(episodeId, dir);
      this.#publish({ type: "episodes", show: this.#ctx.key });
      return;
    }
    if (filename.endsWith(".jsonl")) {
      const runId = filename.slice(0, -".jsonl".length);
      // `<runId>.troubleshooting.jsonl` also ends in .jsonl and is not a run log; its would-be
      // run id carries a dot, which RUN_ID refuses.
      if (RUN_ID.test(runId)) void this.#tailAndPublish(episodeId, runId);
      return;
    }
    // A lock appearing or disappearing is a run starting or stopping, which is a Board fact
    // rather than a log one: there is nothing new to read, but every row's status may have
    // changed.
    if (filename.endsWith(".lock")) this.#publish({ type: "episodes", show: this.#ctx.key });
  }

  /** Tails the run logs in one directory — used when a watcher is first attached, and whenever a
   *  change arrives without a filename.
   *
   *  Two of them, not all of them: the episode's latest run, and any run the store is already
   *  caching. The latest run is the only log anything will ever append to — one lock per run,
   *  and a launch is refused while the previous run is live — so it is the one a watcher
   *  attached to a directory that already had a log in it would otherwise never read, which is
   *  exactly the case the poll creates when a worker makes `runs/` and writes its first lines in
   *  the same moment. Older runs are finished and inert; reading them at startup would load
   *  every run the show has ever made into memory to answer a question nobody asked, and
   *  `get()` tails one on demand when an operator opens it. */
  async #rescanDir(episodeId: string, dir: string): Promise<void> {
    let names: string[];
    try { names = await readdir(dir); } catch { return; }
    const runIds = names
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => n.slice(0, -".jsonl".length))
      .filter((id) => RUN_ID.test(id))
      .sort();
    const latest = runIds[runIds.length - 1];
    for (const runId of runIds) {
      if (runId === latest || this.#logs.has(`${episodeId}/${runId}`)) await this.#tailAndPublish(episodeId, runId);
    }
  }

  /** The poll: re-lists the show's episodes, watches any whose runs directory has appeared, and
   *  says so when the list itself changed — a new episode is a new Board row. */
  async #rescan(): Promise<void> {
    if (this.#closed) return;
    // The bible pass first and in its own try, so a show whose episode list cannot be read — a
    // directory being restored, a volume being mounted — still has its interview watched. The
    // first run of a bible file is created by the route that starts it, and this is what notices.
    for (const entry of BIBLE_FILES) {
      if (entry.mode !== "scaffold") await this.#watchSetup(entry.key);
    }
    let ids: string[];
    try { ids = await listEpisodeIds(this.#ctx.showRoot, this.#ctx.show); } catch { return; }
    const changed = ids.length !== this.#episodeIds.length || ids.some((id, i) => id !== this.#episodeIds[i]);
    this.#episodeIds = ids;
    for (const id of ids) await this.#watchEpisode(id);
    if (changed) this.#publish({ type: "episodes", show: this.#ctx.key });
  }
}
