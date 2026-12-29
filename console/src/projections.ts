import type { BibleRow, BibleState, EpisodeRow, RunStatus, RunView, ScriptFinding, ScriptMarks, ShowInfo, StepRow } from "../shared/types.js";

/** The client's projections: every judgment the four surfaces make about the data the server
 *  hands them, as functions of their arguments and a clock the caller passes in.
 *
 *  They live outside the components for one reason: they are the judgments worth asserting, and a
 *  judgment inside a component is asserted only by rendering one. A stall label that turns amber
 *  at the wrong minute, a tab title that misses an episode waiting on the showrunner, or a
 *  rejection note composed in an order that depends on which shot was clicked first are all
 *  failures nobody would notice by looking. (This file's header used to say the suite had no DOM
 *  at all; since Plan H's ruling H-10 a test may opt into jsdom with a per-file pragma — see
 *  `vitest.config.ts` and `test/client/ProgressBar.test.tsx`. The argument for keeping these
 *  functions out here is unchanged and is the one above: a pure function is the cheaper and more
 *  exact place to assert a judgment, not the only possible one.)
 *
 *  Every one of them takes `now` rather than reading the clock, so a test states the moment it is
 *  asking about. The default is `Date.now()`, which is what a component passes. */

/** How long a run may go without an event before the Run page calls it stalled: spec §6.6's
 *  fourteen minutes, which is longer than the slowest legitimate agent step and shorter than any
 *  silence an operator should sit through. */
export const STALL_MS = 14 * 60_000;

/** The one step of the episode pipeline that is legitimately silent for hours — the Remotion
 *  render, which has a four-hour timeout and (until Plan E's Task 7 gives it progress events)
 *  writes nothing between its start and its finish. */
export const RENDER_STEP_ID = "render";

/** The three kinds of stage, which are the three colours the Board and the Run page draw:
 *  a `NEEDS_` stage is blocked on the showrunner's own work, a `DRAFT_` stage is work in flight
 *  or waiting at a gate, and everything else is a milestone the episode has passed. */
export type StageKind = "needs" | "draft" | "approved";

function at(now: Date | number): number {
  return typeof now === "number" ? now : now.getTime();
}

/** Milliseconds between `iso` and `now`, clamped at zero, or undefined when `iso` is absent or
 *  not a timestamp. Clamped because the console and the worker can be on different machines: a
 *  clock a second behind the log's would otherwise draw a negative age. */
function since(iso: string | undefined, now: Date | number): number | undefined {
  if (iso === undefined || iso === "") return undefined;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return undefined;
  return Math.max(0, at(now) - then);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** A duration as the console says it: minutes and seconds under an hour ("12m 05s"), hours and
 *  minutes past one ("3h 07m"). Two units, never three: the third is noise at every altitude the
 *  console draws. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total >= 3600) return `${Math.floor(total / 3600)}h ${pad(Math.floor((total % 3600) / 60))}m`;
  return `${Math.floor(total / 60)}m ${pad(total % 60)}s`;
}

/** How long ago `sinceIso` was, in the form above — or "—" for a timestamp that is absent or
 *  unreadable, which is the honest answer for a run that has not written an event yet. */
export function elapsed(sinceIso: string | undefined, now: Date | number = Date.now()): string {
  const ms = since(sinceIso, now);
  return ms === undefined ? "—" : duration(ms);
}

/** Whether a run has been silent long enough to want attention. A run with no last event at all
 *  is not stalled: it has not started, and the Board says "no runs" rather than colouring it. */
export function stalled(lastEventAt: string | undefined, now: Date | number = Date.now(), thresholdMs = STALL_MS): boolean {
  const ms = since(lastEventAt, now);
  return ms !== undefined && ms >= thresholdMs;
}

/** Whether a Board row's "since the last event" clock reads amber: the run has been silent past
 *  the stall threshold **and** it is a run that could be moving — `running` or `crashed`. An idle
 *  or completed run is quiet because it has finished, and a run parked at a gate is quiet because
 *  it is waiting for the person reading the Board.
 *
 *  **A run asleep until a usage limit resets is exempt** (Plan I). It is silent for hours by
 *  design, the engine's own sentence under its stage chip says why, and amber means "this may be
 *  stuck" — the same reasoning `silentRender` applies to a render that reports no frames. The
 *  exemption is keyed on the row's `waitingNote`, as every other judgment about a limit wait is,
 *  because the run itself reads `running`: a worker is holding it and beating its lock.
 *
 *  A function rather than a condition written inline in the page, so the Board's own markup
 *  carries no judgment. **What it shares with `stallState` is the rule, not the code**: both
 *  exempt a limit wait from the amber, and each keys that exemption on the shape it is handed —
 *  this one on `EpisodeRow.waitingNote`, the row-level summary the server derives through
 *  `waitingOf`, and `stallState` on the `note` of the `RunView`'s own step rows. They are not one
 *  predicate because they are not one question: a Board row is one line about a whole run, and
 *  `stallState` also has a render's silence and "no events yet" to answer for and no run status to
 *  read. The two comments name each other so the next reader of either finds the other. */
export function quietRow(row: Pick<EpisodeRow, "status" | "lastEventAt" | "waitingNote">, now: Date | number = Date.now(), thresholdMs = STALL_MS): boolean {
  if (waitingNote(row) !== undefined) return false;
  return stalled(row.lastEventAt, now, thresholdMs) && (row.status === "running" || row.status === "crashed");
}

/** A stage string as the operator reads it, and the kind that colours it. The underscores become
 *  spaces because the stage is a label here and not an identifier. */
export function stageLabel(stage: string): { kind: StageKind; text: string } {
  const text = stage.replace(/_/g, " ");
  if (stage.startsWith("NEEDS_")) return { kind: "needs", text };
  if (stage.startsWith("DRAFT_")) return { kind: "draft", text };
  return { kind: "approved", text };
}

/** The first line of a multi-line string, trimmed: what a Board row and a rail line have space
 *  for of a step's error or result. */
export function firstLine(text: string | undefined): string {
  if (text === undefined) return "";
  const line = text.split("\n")[0];
  return line === undefined ? "" : line.trim();
}

/** A string cut to at most `limit` characters, the ellipsis counted in: unchanged when it already
 *  fits, otherwise its first `limit - 1` characters and `…`. The Board's failed chip draws a
 *  step's error through `firstLine` and then this, because an error the engine wrote as one long
 *  line is still one line, and one line of two hundred characters widens the row it sits in. */
export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

/** How long a gate's summary line may be before it is cut, with the ellipsis counted in. Long
 *  enough for the longest first line any gate template produces ("Images ready for s02e01 — view
 *  Production/s02e01/images/" is 56 characters), short enough that a message written as one
 *  unbroken paragraph cannot widen the page the expander was collapsed to protect. */
const GATE_SUMMARY_LIMIT = 140;

/** The first line of a gate's message, as the collapsed expander's summary says it.
 *
 *  **Why the first line is enough.** Every gate template in the show scaffold opens with one
 *  sentence naming what is ready and where it is — "Script drafted: Episodes/s02e01/script.md",
 *  "Outline ready: …", "Images ready for s02e01 — view …"
 *  (`tools/templates/prompts/*.gate.md`) — and everything after it is the reviewers' raw verdicts.
 *  So the first line is the half of the message that says what the gate is about, and the rest is
 *  the half Ryan asked to be folded away: the ruling of 2026-10-15, at the s02e01 script gate,
 *  where the page opened on seven reviewers' JSON and the script was below it.
 *
 *  **A pure function and not a slice in the page, because three things can go wrong with it and
 *  none of them is visible by looking at a rendered expander.** A message whose first line is
 *  blank would leave the summary reading "the gate's message — " with nothing after the dash. A
 *  message written as markdown whose first line is a heading would put "## what to check" on the
 *  screen, markers and all. And a message with no line breaks at all has a "first line" that is
 *  the whole wall of text, which would widen the page the collapse exists to protect.
 *
 *  It is therefore not `firstLine`, which trims one line and nothing else and is right for the
 *  step errors it serves. This one skips blank lines, strips the leading blockquote, heading and
 *  bullet markers, drops bold markers, collapses runs of whitespace, and caps the result at
 *  `GATE_SUMMARY_LIMIT`. The empty string is the honest answer for a message with nothing in it,
 *  and the caller renders the bare label rather than a dangling dash. */
export function gateSummaryLine(message: string): string {
  for (const raw of message.split("\n")) {
    const line = raw
      .replace(/^[\s>]+/, "")
      .replace(/^#{1,6}\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/\*\*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (line === "") continue;
    return line.length > GATE_SUMMARY_LIMIT ? `${line.slice(0, GATE_SUMMARY_LIMIT - 1).trimEnd()}…` : line;
  }
  return "";
}

/** A step's progress as one line: the count, the unit, the rate when the log supports one, and
 *  the ETA when the rate is positive.
 *
 *  The rate is reported per minute rather than per second once it falls below a tenth of a unit a
 *  second, because "0.0/s" is what a loop one scene every four minutes would otherwise read as —
 *  a number that looks like a stuck step rather than a slow one. */
export function progressLabel(p: NonNullable<StepRow["progress"]>): string {
  const parts: string[] = [p.total > 0 ? `${p.done}/${p.total} ${p.unit}`.trim() : `${p.done} ${p.unit}`.trim()];
  const rate = p.ratePerSec;
  if (rate !== undefined && rate > 0) {
    parts.push(rate >= 0.1 ? `${Math.round(rate * 10) / 10}/s` : `${Math.round(rate * 600) / 10}/min`);
  }
  if (p.etaSec !== undefined && Number.isFinite(p.etaSec)) parts.push(`ETA ${duration(p.etaSec * 1000)}`);
  return parts.join(" · ");
}

/** Whether the run's in-flight step is a render that has not reported any progress.
 *
 *  This is the Run page's one exemption from the stall clock, and it is keyed on the absence of
 *  progress rather than on the step id alone (the SDD ledger's T7 ↔ T6 ruling, 2026-10-02): the
 *  render is silent only until Plan E's Task 7 teaches it to report frames, and keying on
 *  progress means the exemption stops applying by itself on the day that lands, with no edit
 *  here. A render that is reporting frames and has still gone quiet for fourteen minutes is a
 *  stalled render, and the page says so. */
export function silentRender(view: Pick<RunView, "position" | "steps">): boolean {
  if (view.position?.stepId !== RENDER_STEP_ID) return false;
  const row = view.steps.find((s) => s.id === RENDER_STEP_ID);
  return row !== undefined && row.status === "running" && row.progress === undefined;
}

/** The "time since the last event" label and whether it is amber — the one number that is beside
 *  all three altitudes of the Run page, because it is the one that answers "is this still
 *  happening?" for a step whose own output says nothing. */
export function stallState(
  view: Pick<RunView, "lastEventAt" | "position" | "steps">, now: Date | number = Date.now(), thresholdMs = STALL_MS,
): { text: string; amber: boolean } {
  if (silentRender(view)) return { text: "render running (silent)", amber: false };
  const ms = since(view.lastEventAt, now);
  if (ms === undefined) return { text: "no events yet", amber: false };
  // A step asleep until a usage limit resets is the other legitimately quiet case (Plan I), and
  // the wait can run for five hours. The age is still printed — "4h 55m since the last event" is
  // true, and it is what the operator wants to know — but it is not amber, because the step
  // altitude below carries the engine's sentence saying what the silence is. The row's `note` is
  // the discriminator: a gate's waiting row carries none, and a gate is a stall worth colouring.
  // This is the same rule `quietRow` applies to a Board row, keyed there on the row's
  // `waitingNote` because that is the shape the Board is handed; the rule is shared, the predicate
  // is not.
  const sleepingOnLimit = view.steps.some((s) => s.note !== undefined && s.note !== "");
  return { text: `${duration(ms)} since the last event`, amber: !sleepingOnLimit && ms >= thresholdMs };
}

/** The rejection note a flagged contact sheet composes: one line per flagged shot, `<shot id>:
 *  <what is wrong with it>`, and the literal "redo" for a shot the operator flagged without
 *  saying why — which is the common case, and means "this one again" rather than nothing.
 *
 *  Ordered by shot id and not by the order the shots were clicked, so the note the fix agent
 *  reads is in the order of the sheet the operator was looking at, and so that re-flagging a shot
 *  does not reshuffle a note that was half written. Ported in purpose from console v1's
 *  `composeShotRejection`, whose single-line `reject <ids> — ` form carried no per-shot reason. */
export function composeShotRejection(flags: Record<string, string>): string {
  return Object.keys(flags).sort().map((id) => {
    const note = (flags[id] ?? "").trim();
    return `${id}: ${note === "" ? "redo" : note}`;
  }).join("\n");
}

/** The notes field recomposed for a new flag set, and the block to remember having written.
 *
 *  Words-in-the-field, never-in-the-wire: flagging a shot writes into the textarea the operator is
 *  about to send, so they can see and edit exactly what the fix agent will read. Which means the
 *  previously composed block has to be found and replaced rather than appended to, or six clicks
 *  would leave six copies of the list in the note.
 *
 *  It is found by exact match on the block this page last composed — passed in as `previousBlock`
 *  — and not by a pattern. Console v1 matched its one-line form with a regex (`/^reject .*? — /`,
 *  `GateCenters.tsx`), which worked because that form ended in a marker; this form is several
 *  lines of `<shot>: <reason>` with no closing marker, and a pattern for it would eventually eat a
 *  line the operator wrote themselves. The composed block is kept at the top, separated from their
 *  own prose by a blank line, and clearing the last flag takes the block back out entirely rather
 *  than leaving the blank line and a heading behind. */
export function composeNotesWithFlags(
  notes: string, previousBlock: string, flags: Record<string, string>,
): { notes: string; block: string } {
  let rest = notes;
  if (previousBlock !== "") {
    const where = rest.indexOf(previousBlock);
    if (where !== -1) {
      rest = rest.slice(0, where) + rest.slice(where + previousBlock.length);
      // The separator this function put there, and nothing more: the operator's own blank lines
      // further down are theirs.
      if (rest.startsWith("\n\n")) rest = rest.slice(2);
      else if (rest.startsWith("\n")) rest = rest.slice(1);
    }
  }
  const block = composeShotRejection(flags);
  if (block === "") return { notes: rest, block };
  return { notes: rest === "" ? block : `${block}\n\n${rest}`, block };
}

/** The sentence a Board row carries for a run that is asleep waiting out a Claude plan usage
 *  limit, or undefined for every other row — the engine's own words, never the console's
 *  (`EpisodeRow.waitingNote`, from the waiting step's `step_waiting` reason).
 *
 *  A function rather than a field read inline, for the reason every judgment in this file is one:
 *  the Board's row draws it, `titleFor` keys its `⏳` form on the same condition, and the two must
 *  not come to disagree about which rows are waiting on a limit. The empty string is treated as no
 *  note, so a reason the engine wrote blank draws nothing rather than an empty line under a chip. */
export function waitingNote(row: Pick<EpisodeRow, "waitingNote">): string | undefined {
  const note = row.waitingNote;
  return note === undefined || note.trim() === "" ? undefined : note;
}

/** When a usage limit resets, as the person at the tab reads a clock: `7:50 PM` on an en-US
 *  machine, `19:50` on a 24-hour one — the ISO the engine recorded, rendered in **the browser's**
 *  zone and locale.
 *
 *  The browser's and not the reset's: the operator is looking at the machine in front of them, and
 *  a time in the SDK's zone would be a number they have to convert before they know whether to
 *  wait. The engine's failure sentences keep the zone they were given, so the two are not in
 *  competition — the log says `7:50pm America/New_York` and the tab says what that is here.
 *
 *  Undefined for an absent or unparseable timestamp, which is why the title's form drops the
 *  `· resets <time>` clause rather than printing `Invalid Date` in a tab. */
export function resetLabel(iso: string | undefined): string | undefined {
  if (iso === undefined || iso === "") return undefined;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** One run as the situation line reads it: the fields `runSituation` judges, and nothing else.
 *
 *  **A structural subset rather than `RunView`, because two differently shaped things carry the
 *  same run.** The Run page holds a whole `RunView` with its step rows; a Board row holds an
 *  `EpisodeRow`, which carries the run's state without its steps (`server/runs.ts`'s `episodeRow`
 *  keeps the gate's identity and not its message, for the same reason: twenty rows of prose is the
 *  Board's whole payload). Both are assignable to this, so each page calls `runSituation` with the
 *  object it already has — no adapter at either call site, and no second copy of the vocabulary.
 *  A `Pick<RunView, …>` could not serve: `RunView.openGate` carries a `message` that an
 *  `EpisodeRow`'s deliberately omits, so a row would not satisfy the `Pick`.
 *
 *  The two optional halves are what tells the callers apart. `steps` is the Run view's and gives
 *  its sentence the in-flight row's loop iteration and progress; `waitingNote` is the Board's
 *  row-level summary of a Plan I wait, which the server derives from the same step rows
 *  (`waitingOf`, `server/runs.ts`). A caller that has neither still gets a subject and a sentence. */
export interface SituationRun {
  status: RunStatus;
  position?: { stepId: string; startedAt: string };
  openGate?: { stepId: string; attempt: number; openedAt: string };
  failed?: { stepId: string; error: string };
  /** The engine's sentence for a run asleep until a usage limit resets, as the Board's row carries
   *  it (`EpisodeRow.waitingNote`). */
  waitingNote?: string;
  /** The one line of an archived episode's `archive.json` marker (`EpisodeRow.archiveNote`) —
   *  where the finished episode is and what made it, which is the whole of what an archived row
   *  has to say. */
  archiveNote?: string;
  /** Which round of the review panel the run is on, as both callers carry it (`RunView.round` and
   *  `EpisodeRow.round`). Absent for every run whose panel has written no `panel_round`. */
  round?: { n: number; costUsd: number };
  /** The run's step rows, which the Run view has and a Board row does not. */
  steps?: StepRow[];
}

/** What one surface says about one run: a subject, a sentence, and the name of the one move that
 *  fits. `action` is a name and not a button, because who may press it is the caller's question
 *  and not this judgment's (`SituationLine`, `src/components/SituationLine.tsx`). */
export interface Situation {
  subject: string;
  sentence: string;
  action?: "gate" | "resume" | "continue";
}

/** The five subjects, which are the whole vocabulary: a reader who has learnt these five has
 *  learnt every claim the console makes about who holds a run. "A worker is on it," keeps its
 *  comma because the sentence after it is the engine's own continuation of it — the reason the
 *  worker is not moving — while the others end their claim and let the sentence start again. */
const SUBJECT_WORKING = "A worker is on it.";
const SUBJECT_WORKING_WAIT = "A worker is on it,";
const SUBJECT_NEEDS_YOU = "Needs you.";
const SUBJECT_DONE = "Done.";
const SUBJECT_NOT_STARTED = "Not started.";

/** The time of day out of an ISO timestamp — `14:05:00` out of `2026-10-15T14:05:00.000Z` — and
 *  the whole string back for anything that is not one.
 *
 *  The log's own zone and not the browser's, which is the opposite of what `resetLabel` does, and
 *  deliberately: a reset time is a *future* moment the operator is deciding whether to wait for,
 *  so it belongs in the clock they are looking at, while a gate's `openedAt` is a moment they will
 *  go looking for in the run's log and the event feed, both of which print the log's timestamps.
 *  This is also the form the gate banner this line replaces used (`Run.tsx`'s `gate-banner`,
 *  before 2026-10-15), so the string on the screen has not moved. */
function clockTime(iso: string): string {
  const t = iso.indexOf("T");
  return t === -1 ? iso : iso.slice(t + 1, t + 9);
}

/** The in-flight step's own row, or undefined when nothing is in flight or the caller has no step
 *  rows (a Board row).
 *
 *  `position` names the step that started last and has not ended; the row beside it carries what
 *  that step is *doing* — its progress, its loop iteration, the engine's sentence for a wait. The
 *  lookup lives here because two surfaces need the same row: the Run page's step altitude draws
 *  it and `runSituation` writes the sentence about it, and a page that found the row its own way
 *  could draw one step underneath a line that named another. */
export function positionStep(run: Pick<SituationRun, "position" | "steps">): StepRow | undefined {
  const stepId = run.position?.stepId;
  if (stepId === undefined) return undefined;
  return run.steps?.find((s) => s.id === stepId);
}

/** How far through its attempts a loop step is — "iteration 3 of 15" — or undefined for a row
 *  that is not a loop or has had no iteration yet.
 *
 *  One function because the same words appear twice on the Run page: in the situation line's
 *  sentence and under the step altitude's elapsed time. It is **not** the step's progress, and the
 *  two numbers are usually different: the draft loop reports "2/12 scenes" against a cap of
 *  fifteen iterations (`StepRow.iteration`, `shared/types.ts`). */
export function iterationLabel(row: Pick<StepRow, "iteration"> | undefined): string | undefined {
  const it = row?.iteration;
  return it === undefined ? undefined : `iteration ${it.n} of ${it.max}`;
}

/** Which round of the review panel the run is on — "round 3" — or undefined on round 1 and for a
 *  run whose panel has written no round at all (`roundOf`, `server/runs.ts`).
 *
 *  **The sentence names a round only from round 2** (Ryan's ruling, 2026-10-15). A run on its first
 *  round reads exactly as it did before Plan J — `tone-check for 2m 10s` — because the clause exists
 *  to tell round 3 from round 1, and "round 1" on twenty working rows of the Board is a clause that
 *  distinguishes nothing while costing every reader of every ordinary run a moment working out that
 *  it means nothing is wrong. **This is the only place that rule lives.** The round itself is
 *  reported for a green round 1 — `RunView.round` and `GateView.round` both carry `{ n: 1, … }` —
 *  because the Gate page's head must agree with the gate's own message, which says "green after 1
 *  round(s)". Withholding the fact at the server to keep one sentence quiet would have made the gate
 *  head contradict a figure the showrunner is approving.
 *
 *  **"round 3" and not "round 3 of N", because there is no N.** Plan J's panel has no cap: the loop
 *  runs until every reviewer passes and the only stop is the weekly quota (ruling 1, "No round
 *  cap"). That is the opposite of `iterationLabel`, whose whole purpose is the denominator — "a loop
 *  on iteration 14 of 15 is about to fail" — and a round with nothing to be close to has nothing to
 *  be "of". The inventory asked this question directly (J-27) and this is the answer: the numerator
 *  alone, which still does the one job the line needs, telling round 3 from round 1.
 *
 *  **And no cost here.** The round's cost is on the gate head, where somebody is deciding whether
 *  to approve what it bought (`src/pages/Gate.tsx`), and in the gate's own message. On a Board of
 *  twenty rows it would be a figure that moves every few minutes beside a step id that is the thing
 *  being read, and `RunView.round` carries it for the surfaces that want it. */
export function roundLabel(run: Pick<SituationRun, "round">): string | undefined {
  const round = run.round;
  return round === undefined || round.n <= 1 ? undefined : `round ${round.n}`;
}

/** The engine's sentence for a run that is asleep waiting out a Claude plan usage limit, from
 *  whichever of the two shapes the caller has: the Board's row-level `waitingNote`, or the step row
 *  the Run view holds.
 *
 *  The step-row rule is the server's own (`waitingOf`, `server/runs.ts`): status `waiting` **and** a
 *  non-empty `note`. A gate's waiting row carries no note, and `projectSteps` clears the note when
 *  the retry's `agent_query` starts — so a row that is both is a wait that is still being slept,
 *  and nothing else is. `stallState` reads the looser "any row with a note", which is right for its
 *  own question (whether to colour a silence) and would be wrong here: this sentence claims a
 *  worker is asleep right now. */
function sleepingNote(run: SituationRun): string | undefined {
  const rowNote = waitingNote(run);
  if (rowNote !== undefined) return rowNote;
  const sleeping = run.steps?.find((s) => s.status === "waiting" && s.note !== undefined && s.note.trim() !== "");
  return sleeping?.note;
}

/** Whether the system is working or waiting on the showrunner, and what for: one subject and one
 *  sentence, rendered by the Run view's status slot and by every row of the Board.
 *
 *  **It exists because a notice is not a status.** Ryan's ruling of 2026-10-15 followed a Run view
 *  showing "resumed — a worker is on it" beside an open script gate: the string was true when the
 *  POST answered and false a second later, because it recorded an action instead of stating the
 *  run's state. Every answer below is derived from the view the page has just fetched, so it
 *  changes on the same refetch the altitudes do (`Run.tsx`'s coalesced `refresh`) and there is no
 *  moment at which it can describe a state the run has left.
 *
 *  **One vocabulary, two surfaces.** The subject is one of the five fixed strings above, so twenty
 *  Board rows and the Run view make the same claim in the same words. `action` names the one move
 *  that fits, and the caller decides whether it may be offered: the Run page renders the two POSTs
 *  only on a show it can act on (`canAct`, ruling H-03) and the open gate always, because that one
 *  is a GET and reading is all a read-only show offers; the Board renders none of them, because its
 *  row's own action button is unchanged.
 *
 *  It re-derives nothing. The elapsed time is `elapsed`, the progress clause is `progressLabel` —
 *  the same function `ProgressBar` renders, so the line and the bar cannot disagree — the in-flight
 *  row is `positionStep`, the iteration clause is `iterationLabel`, the round clause is
 *  `roundLabel`, and a usage-limit wait is read the way the server reads it (`sleepingNote`).
 *
 *  **The round is said in the working sentence only** (Plan J, ruling 8). A run parked at the
 *  script gate has a round to report, and it is reported one click away in the gate's own head,
 *  where the person deciding whether to approve the panel's work is reading (`src/pages/Gate.tsx`)
 *  — and in the gate's rendered message. Saying it here as well would be two places to keep in
 *  agreement about one fact, and the Board's question about a parked run is who holds it, which the
 *  gate sentence already answers. A failed run says its round too, in the engine's own stop
 *  sentence: the weekly-quota failure names the round it stopped on, and the `failed` arm below
 *  prints that error's first line verbatim.
 *
 *  **The order of the checks is the status, except that a usage-limit wait outranks the working
 *  sentence.** Such a run reads `running`, because a worker is holding it and beating its lock
 *  (spec §4.2), so a line that took the status at its word would say "`draft` for 4h 55m" about a
 *  step that has been asleep since the afternoon — the reading Plan I exists to prevent. */
export function runSituation(run: SituationRun, now: Date | number = Date.now()): Situation {
  switch (run.status) {
    case "waiting": {
      const gate = run.openGate;
      if (gate === undefined) return { subject: SUBJECT_NEEDS_YOU, sentence: "This run is waiting for an answer." };
      return {
        subject: SUBJECT_NEEDS_YOU,
        sentence: `${gate.stepId} has been waiting for an answer since ${clockTime(gate.openedAt)} (attempt ${gate.attempt}).`,
        action: "gate",
      };
    }
    case "failed": {
      const failed = run.failed;
      // A failure the run's state no longer calls one has no step to name (`failedOf`,
      // `server/runs.ts`, answers undefined for a `step_failed` a later resume swept away), and
      // Resume is still the move: it runs the run again from wherever it stopped.
      if (failed === undefined) return { subject: SUBJECT_NEEDS_YOU, sentence: "This run failed. Resume runs it again from where it stopped.", action: "resume" };
      return {
        subject: SUBJECT_NEEDS_YOU,
        sentence: `Failed at ${failed.stepId}: ${firstLine(failed.error)}. Resume runs it again from there.`,
        action: "resume",
      };
    }
    case "crashed":
      return { subject: SUBJECT_NEEDS_YOU, sentence: "No process is holding this run. Continue puts a worker back on it.", action: "continue" };
    case "completed":
      return { subject: SUBJECT_DONE, sentence: "Nothing needs you." };
    case "archived":
      // An episode finished outside the engine. The marker's one line is the whole of what the row
      // has to say — where the finished episode is and what made it — and it is said here rather
      // than twice, which is why the Board's archived chip is the bare word (`Board.tsx`).
      return { subject: SUBJECT_DONE, sentence: run.archiveNote ?? "Finished outside the engine." };
    case "none":
      return { subject: SUBJECT_NOT_STARTED, sentence: "" };
    case "running": {
      const note = sleepingNote(run);
      if (note !== undefined) return { subject: SUBJECT_WORKING_WAIT, sentence: note };
      const position = run.position;
      if (position === undefined) return { subject: SUBJECT_WORKING, sentence: "a step is in flight" };
      const row = positionStep(run);
      let sentence = `${position.stepId} for ${elapsed(position.startedAt, now)}`;
      // The round and the loop's iteration share one parenthetical, the round first, because the
      // round is what *contains* the iteration: Plan J's panel re-runs the whole review round, and
      // any loop inside it is counting its own attempts within that round. The live pipeline cannot
      // produce both at once — a round's steps are one guard and seven agent steps, `revise` having
      // become a single fresh call per round (ruling 4) — but the order is decided here rather than
      // left to whichever clause happened to be appended first.
      const clauses = [roundLabel(run), iterationLabel(row)].filter((c) => c !== undefined);
      if (clauses.length > 0) sentence += ` (${clauses.join(", ")})`;
      if (row?.progress !== undefined) sentence += ` · ${progressLabel(row.progress)}`;
      return { subject: SUBJECT_WORKING, sentence };
    }
    default:
      // Every `RunStatus` is answered above; a status the wire grew that this code has not learnt
      // says so rather than rendering an empty line.
      return { subject: SUBJECT_WORKING, sentence: String(run.status) };
  }
}

/** The one row of a show that most wants the person at the console, or undefined when none does:
 *  the first `waiting` row; else the first `failed` or `crashed` row; else the first row asleep on
 *  a usage limit (`waitingNote` present); else the first `running` row. "First" is Board order.
 *
 *  **One picker, shared by the tab title and the Shows front door**, so the two can never rank a
 *  show's episodes differently: `titleFor` renders the row this returns, and the front door names
 *  the same row. The reasons for the order are the title's and are written on `titleFor` below.
 *
 *  The usage-limit rung is keyed on `waitingNote` and not on a status, because such a run reads
 *  `running` (the worker holds the lock while it sleeps), and it sits above the `running` rung for
 *  the same reason: checked the other way round, a running row with a note would be picked as
 *  working. Completed, archived and never-run rows match no rung. */
export function attentionRow(rows: EpisodeRow[]): EpisodeRow | undefined {
  return rows.find((r) => r.status === "waiting")
    ?? rows.find((r) => r.status === "failed" || r.status === "crashed")
    ?? rows.find((r) => waitingNote(r) !== undefined)
    ?? rows.find((r) => r.status === "running");
}

/** The document title: the console's entire alerting story, since the spec rules out web
 *  notifications on a LAN (http is not a secure context) and the console makes no sound.
 *
 *  Five forms, read in order of what the person at the tab can do about them. An episode waiting
 *  on the showrunner wins everything, because only that one is a question addressed to them. A
 *  **failed or crashed** run comes next — `⚠ <id> FAILED` or `⚠ <id> CRASHED` — because it is a
 *  run that has stopped and will not restart itself, and a tab that reported it as idle let an
 *  episode sit broken for as long as nobody opened the Board. A run **asleep until a usage limit
 *  resets** is third — `⏳ <id> WAITING · resets 7:50 PM` — and the two neighbours are what place
 *  it: it ranks under `⚠` because a wait is a job the console is already doing and a failure is
 *  one only the operator can finish, and over the working form because a tab reading
 *  `● s02e01 DRAFT_SCRIPT · 94m` for a run that is asleep until the evening sends its reader
 *  looking for a hung step (Plan I, the display ruling). A run that is working is fourth, with the
 *  whole minutes since it last moved. Everything else is idle.
 *
 *  **The `⏳` form cannot be keyed on a status**, and that is the one subtlety here. The wait
 *  happens inside the worker with the run's lock heartbeat going (spec §4.2), so such a run reads
 *  `running` — a process really is holding it — and the row says it is waiting by carrying
 *  `waitingNote`. The check is therefore the note's presence, which is also why it must sit above
 *  the `running` form rather than inside it.
 *
 *  Each form names the first row in Board order that matches, so a show with two waiting episodes
 *  names the earlier one and the title does not flicker between them.
 *
 *  **An archived row matches no form and so is ignored.** Its status is "archived" — not waiting,
 *  not broken, not running — so a show whose whole first season is archived reads as idle, which
 *  it is: an archived episode was finished outside the engine and there is nothing for the person
 *  at the tab to do about it.
 *
 *  **The show is named by `showLabel`, which carries the key as well as the name**, because one
 *  console now holds every show on the machine and a name alone cannot tell two of them apart:
 *  the two repositories this console was measured against declare the **same** `showName` and the
 *  same `showSlug` (ruling H-02, inventory §2.1). A tab naming only that shared name, on a console
 *  holding both, would be asking for the showrunner without saying where.
 *
 *  **A read-only show is always idle**, whatever its rows say. Every one of the other three forms
 *  is a claim about something the reader can do — answer a gate, restart a run that has stopped,
 *  watch one that is working — and on a read-only show the console offers none of those: the
 *  server answers 403 to every POST to it, so the Gate page draws no answer and the action bar no
 *  recovery (ruling H-03). A tab reading `⏸ s02e01 NEEDS YOU` for a show whose gate cannot be
 *  answered here asks for a showrunner who would arrive and find no button, which is the one
 *  failure the title exists to prevent. The cost is recorded rather than hidden: a crashed run in
 *  a read-only show is not announced in the tab, because nothing in this console can continue it.
 *
 *  The name and the key both come from `GET /api/shows/<key>` and never from code: this
 *  repository names no show. */
export function titleFor(show: TitleShow, rows: EpisodeRow[] | null, now: Date | number = Date.now()): string {
  const label = showLabel(show);
  const idle = `${label} console`;
  if (show.readOnly || rows === null) return idle;
  const row = attentionRow(rows);
  if (row === undefined) return idle;
  // The branches test the picked row in `attentionRow`'s own rung order, so the rung that picked a
  // row is the branch that renders it: a running row carrying a note reaches the `⏳` branch
  // before the `●` one, exactly as it reached the usage-limit rung before the running one.
  if (row.status === "waiting") return `⏸ ${row.id} NEEDS YOU — ${label}`;
  if (row.status === "failed" || row.status === "crashed") return `⚠ ${row.id} ${row.status === "failed" ? "FAILED" : "CRASHED"} — ${label}`;
  if (waitingNote(row) !== undefined) {
    const resets = resetLabel(row.waitingUntil);
    return `⏳ ${row.id} WAITING${resets === undefined ? "" : ` · resets ${resets}`} — ${label}`;
  }
  if (row.status === "running") {
    const minutes = Math.floor((since(row.lastEventAt, now) ?? 0) / 60_000);
    return `● ${row.id} ${row.stage} · ${minutes}m — ${label}`;
  }
  return idle;
}

/** The three fields of a show that a title has to carry: what to call it, what tells it from
 *  another show of the same name, and whether anything in it can be acted on from this console. A
 *  `Pick` of `ShowInfo` rather than the whole of it, so a test states a show in three fields and
 *  not in nine. */
export type TitleShow = Pick<ShowInfo, "showName" | "key" | "readOnly">;

/** How a show is named wherever one show has to be told from another: `<showName> · <key>`.
 *
 *  One function shared by the chrome's link (`App.tsx`) and the document title (`titleFor`), so
 *  the header and the tab cannot name the same show two ways. The key is not decoration: the two
 *  shows this console was measured against declare the same `showName` and the same `showSlug`
 *  (inventory §2.1), and the key is the only thing that distinguishes them — it is also the
 *  segment in the url the operator is looking at, so a label that carries it can be matched
 *  against the address bar.
 *
 *  It takes the two fields it reads rather than `TitleShow`, because how a show is *named* has
 *  nothing to do with whether it may be written to. */
export function showLabel(show: Pick<ShowInfo, "showName" | "key">): string {
  return `${show.showName} · ${show.key}`;
}

/** The reason a Board row is a show's own read failure rather than an episode, or undefined when
 *  it is an ordinary row.
 *
 *  The server gathers the Board's rows per show and catches per show, so a show whose episode
 *  files throw — a malformed `images/prompts.json`, an unreadable `Canon/refs.json` — yields one
 *  row with an empty `id` carrying the reason instead of a 500 that names no show (ruling H-14,
 *  and `EpisodeRow.error` in `shared/types.ts`). That row has no episode, no stage anybody
 *  derived and no action anybody could take, so the Board must draw it as what it is rather than
 *  running it through the ordinary template, which would print an empty title beside a blank stage
 *  chip and a launch button for an episode that does not exist.
 *
 *  A function and not an inline test in the component, because this is the rule that decides which
 *  of two templates a row gets, and it is the kind of rule that is wrong silently: a Board that
 *  stopped recognising the row would show an empty row instead of the reason a whole show is
 *  missing. */
export function showReadFailure(row: EpisodeRow): string | undefined {
  if (row.id !== "") return undefined;
  const reason = row.error?.trim() ?? "";
  return reason === "" ? undefined : reason;
}

/** The one line a read-only show renders in place of a button whose POST the server would refuse.
 *
 *  `refused` says what is not on offer here, in the words of the place it is rendered; the rest is
 *  the same sentence everywhere, because the reason is the same everywhere. The key is named
 *  because a console holds several shows and the operator has to know which one is read-only
 *  without reading the address bar.
 *
 *  **Why a line and not a disabled button:** a read-only show refuses *every* POST with 403
 *  (`server/app.ts`'s show middleware, ruling H-03). The two shows this console was measured
 *  against name one NAS root and one final filename, so a single write in the retired tree
 *  overwrites a finished season — and a button that is offered and then refused teaches the
 *  operator that the console has a move it does not have. */
export function readOnlyLine(key: string, refused: string): string {
  return `${key} is read-only: ${refused}. Two registered shows can name one NAS root, and a write in the wrong tree would overwrite a finished season.`;
}

/** The schemes a link rendered from a gate's message or an episode's markdown may carry.
 *  Everything else — `javascript:`, `data:`, `vbscript:` — is dropped, and the link renders as
 *  plain text. The prose this is applied to was written by an agent or by a prompt file, so it is
 *  input and not markup, however much it looks like the latter. */
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/** `href` if it is safe to put in the DOM, else undefined. A url with no scheme at all (a path,
 *  a fragment, a bare filename) is kept: those resolve against this console's own origin, which
 *  is the only origin it talks to.
 *
 *  **Tab, line feed and carriage return are stripped before the scheme is read, and the stripped
 *  string is what is returned.** A browser's URL parser removes those three characters from a url
 *  before it parses one, so `java<tab>script:alert(1)` — which `marked` keeps verbatim out of a
 *  markdown destination in angle brackets — has no scheme that this function would recognise, is
 *  classified as a relative url, and is navigated to as `javascript:alert(1)` by the browser that
 *  stripped the tab. Judging the same string the browser will judge is the whole fix. The prose
 *  this is applied to is a gate's rendered message and the episode's own markdown, which is agent
 *  output: input, however much it looks like markup. */
export function safeHref(href: string | null | undefined): string | undefined {
  if (href === null || href === undefined) return undefined;
  const cleaned = href.replace(/[\t\n\r]/g, "").trim();
  if (cleaned === "") return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned);
  const name = scheme?.[1];
  // No scheme at all is a relative url, which is this console's own origin.
  if (name === undefined) return cleaned;
  return SAFE_SCHEMES.has(`${name.toLowerCase()}:`) ? cleaned : undefined;
}

// ── the Bible page ────────────────────────────────────────────────────────────────────────────

/** Which of the Bible page's six panels one bible file gets.
 *
 *  Six and not nine, because three of the nine `BibleState`s share one panel (the three ways an
 *  approval is recorded all draw the finished file read-only) and two more share another (`stalled`
 *  and `failed` both draw a reason and a "start again"). The names are the panels' own, so the page
 *  renders one branch per name rather than one per state. */
export type BiblePanel = "questions" | "running" | "gate" | "approved" | "trouble" | "scaffold";

/** The state → panel table, as a `Record` rather than a `switch`, so that a tenth `BibleState`
 *  added to `shared/types.ts` is a compile error here instead of a file that silently renders
 *  nothing. */
const PANEL_BY_STATE: Record<BibleState, BiblePanel> = {
  pending: "questions",
  answering: "questions",
  running: "running",
  gate: "gate",
  approved: "approved",
  imported: "approved",
  "written-by-author": "approved",
  stalled: "trouble",
  failed: "trouble",
};

/** The panel one bible file's view gets: the mode is read **before** the state, which is the whole
 *  reason this is a function and not an inline test.
 *
 *  A scaffold file (`continuity-ledger`, `voice-registry`) reads `pending` for the life of the show
 *  — nothing ever writes a setup log for it, because the episode pipeline fills it
 *  (`shared/types.ts`'s `BibleRow`) — so a page that selected on the state alone would offer the
 *  author a question form and a "Write it" button for a file whose run route answers 409. The mode
 *  is the fact that settles it.
 *
 *  Takes the two fields it reads, so the Bible page can ask the question of a `BibleRow` from the
 *  rail or of the whole `BibleFileView`. */
export function biblePanelFor(row: Pick<BibleRow, "state" | "mode">): BiblePanel {
  if (row.mode === "scaffold") return "scaffold";
  return PANEL_BY_STATE[row.state];
}

/** The chip class the rail draws one bible state with, out of the stylesheet the Board already
 *  uses, so the two pages cannot come to mean different things by one colour: amber is "blocked on
 *  you", blue is "in flight", green is "a milestone that has been passed", red is "ended badly".
 *  A gate is amber for the same reason an episode waiting on the showrunner is. */
export function bibleChipClass(state: BibleState): string {
  switch (state) {
    case "pending": return "chip chip-none";
    case "answering": return "chip chip-draft";
    case "running": return "chip chip-running";
    case "gate": return "chip chip-waiting";
    case "approved": case "imported": case "written-by-author": return "chip chip-approved";
    default: return "chip chip-failed";
  }
}

/** Whether the question form holds anything that is not on disk.
 *
 *  **Compared trimmed**, both sides: an answer the author added a newline to is not a different
 *  answer, and a textarea holding only whitespace is an unanswered question — `writeAnswers`
 *  records those as `(blank)` either way. Absent and empty are the same thing on both sides, so a
 *  heading the saved record has never carried and a textarea nobody has typed in are equal.
 *
 *  It gates "Save answers", and it decides whether "Write it" posts the answers before it starts
 *  the run: the writer agent reads the answers off disk, and a browser that started a twenty-minute
 *  writer against answers still sitting in a textarea would be the one way this surface is worse
 *  than the terminal, which writes every answer the moment it is given. */
export function answersDirty(saved: Record<string, string>, current: Record<string, string>): boolean {
  for (const heading of new Set([...Object.keys(saved), ...Object.keys(current)])) {
    if ((saved[heading] ?? "").trim() !== (current[heading] ?? "").trim()) return true;
  }
  return false;
}

/** The three ways an approval is recorded, which is what `isApproved` counts and what the Finish
 *  panel's condition is written over. Exported because the rail labels them and the test asserts
 *  the set. */
export const BIBLE_APPROVED_STATES: readonly BibleState[] = ["approved", "imported", "written-by-author"];

/** Whether every gated bible file is approved — the condition the Finish panel appears under, and
 *  the client's half of `POST bible/finish`'s own refusal.
 *
 *  The two scaffold rows are skipped because they are never gated: `unapprovedBibleFiles`
 *  (`server/bible.ts`) skips them too, and a panel that waited for them would never appear at all.
 *  `null` — the rows have not answered yet — is false, so a Finish panel never flashes up for the
 *  length of a fetch and is then withdrawn. */
export function bibleFinishable(rows: BibleRow[] | null): boolean {
  if (rows === null || rows.length === 0) return false;
  return rows.every((row) => row.mode === "scaffold" || BIBLE_APPROVED_STATES.includes(row.state));
}

/** Whether a `setup` notice carries anything the open gate has not already been shown — the one
 *  question the Bible page's channel handler asks while a gate is on screen.
 *
 *  **The page does not refetch under an open gate**, because the attempt the author is reading is
 *  the attempt their answer will carry back as `expectedAttempt`; it raises a banner instead. The
 *  comparison here is what decides whether there is anything to raise one about: `at` is the
 *  notice's offset and `seen` the offset the view on screen was built from
 *  (`SetupRunView.offset`). A lock appearing or disappearing publishes the offset the store
 *  already holds — a run starting or stopping, with nothing new in the log — and the banner used to
 *  fire on those, telling the author "this file has written to its log since you opened the gate"
 *  when nothing had. A banner that cries wolf is a banner the author learns to ignore, and this is
 *  the one banner on the page that matters.
 *
 *  `seen` is `undefined` for a view with no run, where any notice is news. */
export function setupNoticeIsNews(at: number, seen: number | undefined): boolean {
  return at > (seen ?? 0);
}

/** A show name as a slug: every non-alphanumeric character removed, so "Harbor Lights" becomes
 *  "HarborLights". Nothing is lower-cased and nothing is substituted for a space.
 *
 *  **This is a copy of `slugFrom` in `tools/src/init/init.ts:117`, and it is a copy on purpose.**
 *  That function is exported from `@showrunner/tools` (`tools/src/index.ts`), but the module
 *  declaring it imports `node:path`, `node:fs/promises` and `@showrunner/engine` at its first three
 *  lines, so importing it here would pull `node:fs` into the browser bundle — the thing
 *  `shared/types.ts`' header forbids and the reason that file carries no value import from the
 *  engine. The New-show form must show the slug **before** the show is made, because the slug is
 *  rendered into `output.mixFilename` and into the names of files on the NAS, so deriving it on the
 *  server after the fact is not an option either.
 *
 *  The copy is pinned rather than trusted: `console/test/client/bible-projection.test.ts` imports
 *  `slugFrom` from `@showrunner/tools` — legal there, because the console's suite runs in Node — and
 *  asserts the two agree over a table of names. If the tools' rule changes, that test fails. */
export function showSlugFrom(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, "");
}

/** The four answers a bible gate takes, as the engine's `GateChoice` spells them. */
export type GateChoiceKey = "approve" | "reject" | "myself" | "import";

/** The gate's four answers with the wording the author reads, in the order the terminal offers
 *  them.
 *
 *  **A copy of `GATE_CHOICES` in `tools/src/init/interview.ts`, for the reason `showSlugFrom`
 *  above records** — that module imports `node:fs/promises` and the engine — and pinned the same
 *  way: `console/test/client/bible-projection.test.ts` asserts these keys and labels equal
 *  `GATE_CHOICES`' imported from `@showrunner/tools`, in order. The wording is not the console's to
 *  improvise: the terminal and the browser must offer the same four answers and say the same thing
 *  about them, or an author who starts a setup in one and finishes it in the other is reading two
 *  different menus. A fifth answer invented here would be an answer `answerGate` has no meaning
 *  for. */
export const GATE_BUTTONS: readonly { key: GateChoiceKey; label: string }[] = [
  { key: "approve", label: "Approve this file as it stands" },
  { key: "reject", label: "Reject it with notes, and let the writer revise it" },
  { key: "myself", label: "I will write this one myself — write the empty template over it and approve" },
  { key: "import", label: "Import a file I already have — copy it over this one and approve" },
];


/** Whether the Shows page should say "no shows are registered yet" — true only when the console
 *  holds no shows **and** refused no registry entry.
 *
 *  The second half is the point. A machine whose every registry entry fails to load holds no shows,
 *  and the page used to draw the fresh-machine line for it: "no shows are registered yet — start
 *  one above". The remedy that line suggests is registering every show again, which is the wrong
 *  one and is destructive to look at — it is the same confusion `readRegistry`'s doc comment cites
 *  to make a malformed registry fatal rather than empty. `null` is "the list has not answered yet",
 *  which is not the empty machine either. */
export function showsPageIsEmpty(shows: unknown[] | null, failed: unknown[]): boolean {
  return shows !== null && shows.length === 0 && failed.length === 0;
}

/** The chip beside a run's recorded engine version: the log records the engine once, at
 *  `run_started`, and a run resumed under later engines keeps that first number — s02e01's run of
 *  2026-10-14 says `engine 0.0.1` after three resumes under derived versions (Ryan, 2026-10-30:
 *  "engine still shows v0.0.1"). The chip says what runs today when it differs; null when the
 *  two agree or either is unknown, so an old log with no version draws nothing. */
export function engineDrift(started: string | undefined, now: string | undefined): string | null {
  if (started === undefined || now === undefined || started === now) return null;
  return `engine now ${now}`;
}

/** The preview the Gate page fetches before a "go back" is clicked (spec 2026-12-09 §5.1): the
 *  server's `GET …/go-back?to=` answer, or null while it is still loading. `sweeps` names the
 *  reset steps whose generated files the return deletes (spec 2026-12-11 §3.3); absent from a
 *  preview served by a console older than that spec, which the page reads as none. */
export type GoBackPreview = { ok: true; reset: string[]; crossedGates: string[]; agents: string[]; sweeps?: string[] } | { ok: false; error: string } | null;

/** The three renderer steps, named here so the preview can say that a sweep through them spares
 *  the shots the showrunner made himself (spec 2026-12-11 §4.2). Exported for the test that ties
 *  these ids to the engine's episode pipeline: a renamed renderer must fail a test, not silently
 *  drop the "shots you made yourself are kept" line. */
export const RENDERERS = new Set(["nano-banana-generate", "image-regenerate-1", "image-regenerate-2"]);

/** The warnings the Gate page prints under the preview's "these run again" line (spec 2026-12-09
 *  §5.1, amended by spec 2026-12-11 §4.2), one sentence per entry, or none. The first names the
 *  reset agent steps: an agent step is never served from cache, so each one reruns even when the
 *  showrunner edited nothing. The second appears when the return crosses `casting-gate`: the gate
 *  is asked again and simply re-confirms the TTS manifest. The third names the
 *  sweep — the steps whose generated files the return deletes — with the audio put plainly when
 *  the audio steps are in it, and the fourth says a shot the showrunner made himself is kept. */
export function goBackPreviewLines(preview: GoBackPreview): string[] {
  if (preview === null || !preview.ok) return [];
  const lines: string[] = [];
  if (preview.agents.length > 0) {
    lines.push(`these agent steps run again whether or not you edited anything, because agent steps are never served from cache: ${preview.agents.join(", ")}`);
  }
  if (preview.crossedGates.includes("casting-gate")) {
    lines.push("a re-asked casting gate simply re-confirms the TTS manifest");
  }
  const sweeps = preview.sweeps ?? [];
  if (sweeps.length > 0) {
    // The audio clause names only what this sweep deletes: a return that sweeps the mix alone
    // must not claim every TTS segment, or the showrunner expects a resynthesis cost the click
    // does not incur.
    const audioParts = [
      ...(sweeps.includes("tts-generate") ? ["every TTS segment"] : []),
      ...(sweeps.includes("audio-mix") ? ["the mix"] : []),
    ];
    const audio = audioParts.length > 0 ? ` — for the audio stage that is ${audioParts.join(" and ")}` : "";
    lines.push(`the generated files of ${sweeps.join(", ")} are deleted and remade${audio}`);
    if (sweeps.some((id) => RENDERERS.has(id))) lines.push("shots you made yourself are kept");
  }
  return lines;
}

/** Whether the go-back button may be pressed, and if not, the one sentence that says why — printed
 *  under the button in the place the reject button prints its own reason. A function and not an
 *  expression inside the component so that the three conditions are tested here: a gate chosen, the
 *  preview loaded and ok, and notes typed. The engine refuses a return without notes, so the page
 *  does not offer one. */
export function goBackReady(input: { to: string; notes: string; preview: GoBackPreview }): { ok: true } | { ok: false; reason: string } {
  if (input.to === "") return { ok: false, reason: "choose the gate to go back to" };
  if (input.notes.trim() === "") return { ok: false, reason: "going back needs notes — the reopened gate shows them" };
  if (input.preview === null) return { ok: false, reason: "reading what this would redo…" };
  if (!input.preview.ok) return { ok: false, reason: input.preview.error };
  return { ok: true };
}

/** The sentence shown in place of a preset list when the show's `audio.fxPresets` is empty. One
 *  constant, because two surfaces print it — the script editor's marks legend and the script
 *  gate's preset finding — and they must not drift apart. */
export const NO_PRESETS_LINE = "none defined — add one to audio.fxPresets in showrunner.json";

/** The script editor's marks legend, composed from the show's own `ScriptMarks` (spec §5.6). Every
 *  item carries a `title`, the hover that says what the mark does; the hover texts are spec §5.6's. */
export interface ScriptMarkLegend {
  /** The example marks with their hovers, in order: a plain tag, an `over` tag (absent when there are no presets), `[BEAT]`, `[PAUSE 2.0]`. */
  examples: { text: string; title: string }[];
  /** `untagged = narrator` and its hover. */
  narrator: { text: string; title: string };
  /** At most three speaker tags, bracketed, main cast first, each hovering the entry's display name. Empty when the index gave none. */
  speakers: { text: string; title: string }[];
  /** The quiet words after the speaker examples: the rule, which matters more than the roster. */
  speakersNote: string;
  /** One per preset: the name, and the hover — the note, a line break, the chain; or the chain alone. */
  presets: { label: string; title: string }[];
  /** `pause 0.2–3.5 s` from the range. */
  pauseLine: string;
  /** The sentence shown in place of the presets when the table is empty. */
  noPresetsLine: string;
}

/** The length of a `[BEAT]` in seconds: the attribution law's number, 0.8 s in
 *  `tools/templates/canon/pipeline-artifacts.md` ("`[BEAT]` is 0.8 s") and in every show's
 *  attribution law as of 2026-12-26 (spec §5.6). A show that changes it would need a config key,
 *  not planned. */
export const BEAT_SECONDS = 0.8;

/** The most speaker tags the legend's Speakers row shows (spec §5.6); the route still answers all. */
const SPEAKER_EXAMPLES = 3;

/** The lines of the script editor's marks legend. The two example tags are the first two of the
 *  main cast, in the list's order; a show whose index marks no one as main cast draws them from
 *  the whole list instead. A show with one such speaker uses that one twice, and a show with no
 *  speakers at all uses the placeholder `NAME`, whose hover says "the speaker". Each example's hover
 *  names the display name of the same pool entry its tag came from. The `over` example uses the
 *  first preset and is left out when the show defines no presets, because there is then no preset
 *  for it to name. The Speakers row shows the first three of the route's speakers (main cast first),
 *  each hovering its display name, and then the rule `any voiced cast name, in caps`. */
export function scriptMarkLegend(marks: ScriptMarks): ScriptMarkLegend {
  const main = marks.speakers.filter((s) => s.main);
  const pool = main.length > 0 ? main : marks.speakers;
  const first = pool[0];
  const second = pool[1] ?? first;
  const tag = (s: ScriptMarks["speakers"][number] | undefined): string => s?.tag ?? "NAME";
  const name = (s: ScriptMarks["speakers"][number] | undefined): string => s?.name ?? "the speaker";
  const preset = marks.presets[0];
  const [lo, hi] = marks.pauseRange;
  const examples = [
    { text: `[${tag(first)}] "…"`, title: `the quoted words in ${name(first)}'s voice; unquoted words stay the narrator's` },
    ...(preset !== undefined
      ? [{ text: `[${tag(second)} over ${preset.name}] "…"`, title: `${name(second)}'s voice through the ${preset.name} preset, quoted words only; nothing carries to the next paragraph` }]
      : []),
    { text: "[BEAT]", title: `a ${BEAT_SECONDS} s pause; the segment splits here` },
    { text: "[PAUSE 2.0]", title: `a pause of exactly n seconds, ${lo} to ${hi}; the segment splits here` },
  ];
  return {
    examples,
    narrator: { text: "untagged = narrator", title: "a paragraph with no tag is read in the narrator's voice" },
    speakers: marks.speakers.slice(0, SPEAKER_EXAMPLES).map((s) => ({ text: `[${s.tag}]`, title: s.name })),
    speakersNote: "any voiced cast name, in caps",
    presets: marks.presets.map((p) => ({ label: p.name, title: p.about !== undefined ? `${p.about}\n${p.chain}` : p.chain })),
    pauseLine: `pause ${lo}–${hi} s`,
    noPresetsLine: NO_PRESETS_LINE,
  };
}

/** The script-gate check's findings as the Gate page shows them: one row per name, not per
 *  paragraph (spec 2026-12-26 §5.7, "One row per name, not per paragraph"). The check answers one
 *  finding per tagged paragraph, so one unknown tag used in fourteen paragraphs is fourteen
 *  findings; this groups them into one row with a `paragraphs` count. A speaker finding groups by
 *  its tag, a preset finding by its preset, and a preset finding whose `preset` is `""` (an over
 *  mark that names none) by its tag, each without regard to case. Rows keep the order of their
 *  first finding, and each row's `finding` is that first finding. */
export function standingFindings(findings: ScriptFinding[]): { finding: ScriptFinding; paragraphs: number }[] {
  const rows = new Map<string, { finding: ScriptFinding; paragraphs: number }>();
  for (const finding of findings) {
    const key = finding.kind === "speaker"
      ? `speaker:${finding.tag.toLowerCase()}`
      : finding.preset === "" ? `preset-empty:${finding.tag.toLowerCase()}` : `preset:${finding.preset.toLowerCase()}`;
    const row = rows.get(key);
    if (row === undefined) rows.set(key, { finding, paragraphs: 1 });
    else row.paragraphs += 1;
  }
  return [...rows.values()];
}
