/** The types the console's server and client both read: the status vocabulary the worker's
 *  outcomes are drawn from, what a reader of a run's lock file can say about the process running
 *  it, and the three altitudes the server serves — the Board's `EpisodeRow`, one run's `RunView`
 *  with its `StepRow`s, and the `EventBatch` a client tails a log with — plus the `GateView` the
 *  Gate page draws and the `WhatHappenedContext` the troubleshooter is handed.
 *
 *  Nothing here imports engine *code*: the client bundles this file, and a value import from the
 *  engine would drag `node:fs` into the browser bundle. That is why `stage`, `kind` and
 *  `StepRow.status` are plain strings rather than the engine's `Stage`, `Step["kind"]` and
 *  `StepStatus` unions. The one exception is the `import type` below, which TypeScript and
 *  esbuild both erase: `WhatHappenedContext.pipeline` *is* the engine's `PipelineDescription`,
 *  and mirroring its twenty fields here would be two declarations to keep in agreement. Keep the
 *  `type` keyword on it. */
import type { PipelineDescription } from "@showrunner/engine";

/** What the console reports for an episode's latest run, or for a run it is showing. Seven
 *  states, and three of them are not in the run log: "none" is an episode that has never run,
 *  "crashed" is a run whose log stops mid-step with no `run_finished` — the worker died, or its
 *  `run()` rejected — and "archived" is an episode that was finished outside the engine, which
 *  says so in an `archive.json` marker beside its files rather than in a log it never had. The
 *  worker's own `WorkerOutcome.status` is the four of these a finished `runOnce` can report:
 *  `Exclude<RunStatus, "none" | "running" | "archived">`. */
export type RunStatus = "none" | "running" | "waiting" | "failed" | "crashed" | "completed" | "archived";

/** One unproduced row of the season plan's slate (`Canon/season-*.md` §The slate), as
 *  `GET /api/shows/:show/slate` serves it. `concept` is the whole Job-of-the-episode cell,
 *  verbatim; it seeds the New-episode premise as an editable snapshot and is never shown on
 *  the Board itself. */
export type SlateRow = {
  id: string;
  title: string;
  status: string;
  concept: string;
  words: number;
};

/** One registered show, as `GET /api/shows` lists it and `GET /api/shows/:show` answers for one.
 *
 *  `key` is the operator's own name for the show, from the registry — the segment every URL
 *  carries and the value every SSE message is stamped with. It is not derived from the config:
 *  `showName` and `showSlug` are the only identity fields a `showrunner.json` has, and the two
 *  shows this console was built against declare the same value for both (ruling H-02). `readOnly`
 *  is why a client draws no Launch button, no gate answer and no New-episode form for a show: the
 *  server refuses every POST to it, and a button that is refused is worse than no button.
 *
 *  Declared here rather than in the client because two things now read it — the client, and the
 *  server's own `/api/shows` route, which builds one of these per context. */
export interface ShowInfo {
  key: string;
  readOnly: boolean;
  showName: string;
  showSlug: string;
  operator: string;
  episodesDir: string;
  productionDir: string;
  stages: string[];
  engineVersion: string;
}

/** One registry entry the console holds but could not load: its key, the root it points at, and
 *  the loader's own message. **Not a `ShowInfo` with fields missing**, and that is the whole point
 *  of the separate type.
 *
 *  A show whose `showrunner.json` could not be read has no `showName`: that field is the config's,
 *  and the config is what failed. Putting these entries in the `shows` list would therefore force
 *  one of two bad things — synthesising a name (the key, printed as though it were the show's) or
 *  relaxing `parseMessage`'s rule that a `hello` carrying one unreadable entry is dropped whole,
 *  which is the rule that keeps the Shows page from drawing a console with a hole in it. Three
 *  fields of their own cost one small validator and leave `ShowInfo`'s nine untouched.
 *
 *  The field is `error` rather than `reason` to match `EpisodeRow.error`, which is the shape
 *  already established for the same class of failure one altitude down: a row the console can name
 *  but cannot read. */
export interface FailedShow {
  key: string;
  root: string;
  error: string;
}

/** What `GET /api/shows` answers: the shows this console holds, and the registry entries it could
 *  not load. An object rather than the bare array this route used to answer, because the failed
 *  entries have to reach the browser — an operator who restarts the console detached and then looks
 *  at the Shows page was otherwise shown a console with one fewer show and no explanation, and on a
 *  machine where every entry failed, a page that read exactly like a fresh machine. */
export interface ShowsList {
  shows: ShowInfo[];
  failed: FailedShow[];
}

/** The worker holding a run, as a reader of the run's `<runId>.lock` sees it. `pid`,
 *  `heartbeatAt` and `groups` are the lock's own fields, written by the worker on every beat;
 *  `alive` is the reader's verdict on `pid` at the moment it read the file, since a lock whose
 *  worker died without its `finally` is still on disk. `groups` are the process-group ids of the
 *  worker's live script children, so the console can kill a render the worker is supervising
 *  without having to find it. */
export interface WorkerInfo {
  pid: number;
  heartbeatAt: string;
  alive: boolean;
  groups: number[];
}

/** One row of the Board: everything the operator needs to decide whether an episode wants
 *  attention, and nothing that requires opening the run. `stage` is a `Stage` string from the
 *  engine's vocabulary and `status` the state of the episode's latest run — "none" when the
 *  episode has never run. The type is a plain string rather than the engine's `Stage` union
 *  because this file is imported by the client, which must not pull the engine (and `node:fs`
 *  with it) into its bundle. `needs` carries the reasons and not only the flags: a row that says
 *  NEEDS_REFS without naming the three references that are missing sends the operator looking.
 *
 *  **An archived episode is `status: "archived"` with `stage` taken from its `archive.json`
 *  marker, `archiveNote` carrying the marker's one line, and every list in `needs` empty** — it
 *  was finished outside the engine and needs nothing. The marker is read only for an episode with
 *  no run logs (`idleEpisodeRow`, `server/episodes.ts`), so it can never contradict a log. */
export interface EpisodeRow {
  id: string;
  /** The `# ` heading of the episode's outline, else of its script, else the id itself. */
  title: string;
  /** A `Stage` string: "IDEA", "DRAFT_OUTLINE", "NEEDS_IMAGES", … */
  stage: string;
  status: RunStatus;
  /** The id of the episode's latest run; absent for an episode that has never run. */
  runId?: string;
  openGate?: { stepId: string; attempt: number; openedAt: string };
  failed?: { stepId: string; error: string };
  /** The step in flight and when it started — the same `{ stepId, startedAt }` the run's own view
   *  carries (`RunView.position`), copied onto the row by `episodeRow` (`server/runs.ts`).
   *
   *  **It is on the row because the Board's situation line names the step.** `runSituation`
   *  (`src/projections.ts`) says "A worker is on it. `draft` for 12m 05s" for a running row, and a
   *  row with no position could only say "a step is in flight" — true of every working episode and
   *  therefore worth nothing to the person reading the Board. The row carries no step *rows*, so
   *  the Board's sentence stops there: the loop iteration and the progress clauses belong to the
   *  Run view, which has them. Absent for a row whose latest run has nothing in flight. */
  position?: { stepId: string; startedAt: string };
  /** Which round of the review panel the latest run is on and what it has cost — the same
   *  `{ n, costUsd }` the run's own view carries (`RunView.round`), copied onto the row by
   *  `episodeRow` (`server/runs.ts`). Absent for a row whose run's panel wrote no round record.
   *
   *  **It is on the row for the same reason `position` is: the Board's situation line says it.**
   *  `runSituation` (`src/projections.ts`) reads `round` and writes "`tone-check` for 2m 10s
   *  (round 3)" — **from round 2 on**, since a round 1 adds nothing to a working sentence
   *  (`roundLabel`) — and the row carries no step rows to derive it from. Without it a Board watching a
   *  panel loop for an hour would draw twenty minutes of `tone-check`, then twenty of `revise`, then
   *  twenty of `tone-check` again, with nothing on the row to say the run was going forward rather
   *  than round in a circle. */
  round?: { n: number; costUsd: number };
  /** Why the episode is blocked, in the operator's words: whether the premise is missing, and
   *  the exact references and showrunner-made shots that are not on disk. Each `refsMissing`
   *  entry mirrors the engine's `MissingRef` (`engine/src/needs.ts`): `kind` is "voice" when the
   *  cast has no usable voice for the character (the Casting screen fixes that) and "file" when
   *  a reference file is absent from disk (it does not), and `line` is the operator-facing text. */
  needs: { ideaMissing: boolean; refsMissing: { kind: "voice" | "file"; line: string }[]; imagesMissing: string[] };
  /** The one line of the episode's `archive.json` marker, shown beside the "archived" chip —
   *  where the finished episode is and what made it. Set only for `status: "archived"`. */
  archiveNote?: string;
  /** The engine's sentence for a run that is asleep waiting out a Claude plan usage limit, taken
   *  from the step that is waiting (`StepRow.note`): "waiting for the usage limit to reset at
   *  7:50pm America/New_York (weekly quota 41%)". The Board prints it under the stage chip and
   *  `titleFor` keys the `⏳` tab form on its presence.
   *
   *  **It is on the row because `status` cannot say this.** The wait happens inside the worker
   *  with the run's lock heartbeat going (spec §4.2), so the run reads `running` — correctly, a
   *  process is holding it — and a Board that only had the status would draw a sleeping run as a
   *  working one and a tab would count the minutes as progress. Absent for every row with no step
   *  waiting on a limit, which includes a row parked at a gate. */
  waitingNote?: string;
  /** When the limit that `waitingNote` names resets, as the ISO the engine recorded. The tab
   *  title renders it in the browser's zone (`⏳ <id> WAITING · resets 7:50 PM — <show> · <key>`);
   *  absent when the row is not waiting on a limit. */
  waitingUntil?: string;
  /** The timestamp of the last event in the latest run's log — the "time since anything moved"
   *  the Board colours by (rows stay in id order). */
  lastEventAt?: string;
  worker?: WorkerInfo;
  /** Set when the store could not read this row's own data to the end, in either of the two ways
   *  that happens. For a run: "this run's log could not be read past byte N: <message>" —
   *  everything else on the row is then derived from the bytes before N, which is a row that has
   *  stopped moving, and a row that has stopped moving without saying so is the worst thing the
   *  Board can show. For an episode with no runs: "archive.json: <reason>" — the archive marker
   *  is there and unreadable, and the stage beside it is the derived one, not the marker's. */
  logError?: string;
  /** Set on the **one** row a show yields when its rows could not be read at all: `id` is the
   *  empty string and this carries the reason.
   *
   *  The Board gathers its rows per show and catches per show, so one show whose episode files
   *  throw — a malformed `images/prompts.json`, an unreadable `Canon/refs.json` — becomes one row
   *  saying so instead of a 500 that tells the operator nothing about which show is at fault
   *  (ruling H-14). `logError` is the narrower fact (this row's own log or marker stopped being
   *  readable); `error` means no row for this show could be built. */
  error?: string;
}

/** One step of a run as the console draws it: the row exists for every step of the pipeline
 *  definition, so a step the log never mentions is `status: "pending"` with nothing else set.
 *  `status` is a `StepStatus` string ("pending", "running", "completed", "failed", "skipped",
 *  "waiting", "bypassed") and `kind` a `Step["kind"]` string ("guard", "script", "agent",
 *  "gate", "loop"); both are plain strings for the same reason `EpisodeRow.stage` is.
 *  `flag` is the one judgment the row carries that the log does not state outright: a loop
 *  iteration that called no tool did nothing, and one that errored failed.
 *
 *  **`waiting` is two different waits, and the row says which by carrying a `note`.** A gate is
 *  open on the step (`gate_opened`), or an agent step is asleep inside the worker until a Claude
 *  plan usage limit resets (`step_waiting`, Plan I) — and the second one carries the engine's
 *  reason sentence in `note` with the reset's ISO in `waitingUntil`, while a gate's row carries
 *  neither. Nothing keys a *move* on either, which is why one status serves both: every gate
 *  affordance in the console keys on the run's own `openGate` field and not on a step's status
 *  (`ActionBar.tsx`, `Board.tsx`), so a step sleeping out a limit can never be mistaken for a
 *  gate awaiting an answer. */
export interface StepRow {
  id: string;
  kind: string;
  status: string;
  startedAt?: string;
  endedAt?: string;
  error?: string;
  result?: unknown;
  progress?: { done: number; total: number; unit: string; message?: string; ratePerSec?: number; etaSec?: number };
  toolCalls?: number;
  flag?: "did-nothing" | "failed-iteration";
  /** Which iteration of a loop step is running, and the cap it is counting towards — the last
   *  `loop_iteration` since this step's last `step_started` (`server/runs.ts`'s `projectSteps`).
   *
   *  **It is not the step's `progress`, and the two numbers are usually different.** A loop's
   *  progress is whatever its pipeline step reports — "2/12 scenes" for the draft loop — while
   *  this is the engine's own count against `maxIterations`, 15 for that same loop
   *  (`engine/src/runner.ts`'s loop executor emits `{ iteration, max }`). The situation line says
   *  both, because "iteration 3 of 15" is how close a loop is to exhausting its cap and "2/12
   *  scenes" is how much of the work it has done, and a loop on iteration 14 of 15 with two
   *  scenes written is about to fail (`runSituation`, `src/projections.ts`).
   *
   *  Set only for a step the log has started and not ended, and cleared by `step_started` and
   *  `step_reset` with the rest of a run's in-flight derivations. */
  iteration?: { n: number; max: number };
  /** The engine's own sentence for why this step is waiting on something that is not a person —
   *  `step_waiting`'s `reason`, verbatim: "waiting for the usage limit to reset at 7:50pm
   *  America/New_York (weekly quota 41%)". Drawn by the Run view's in-flight line and, through
   *  `EpisodeRow.waitingNote`, under the Board's stage chip.
   *
   *  **Cleared when the retry begins, and again when the step ends.** The sleep ends at the
   *  retry's `agent_query` — the executor then runs a full query, minutes of it — and the row goes
   *  back to `running` there, because a row still saying "waiting for the usage limit to reset at
   *  7:50pm" while that query is working would be the console reporting a sleep as the reason a
   *  busy step is quiet. The step's own `step_completed` or `step_failed` clears it too, for the
   *  same reason one step further on. */
  note?: string;
  /** When the limit that `note` names resets, as the ISO the engine recorded (`step_waiting`'s
   *  `resetsAt` — the reset itself, not the minute of grace the worker sleeps past it). Carried as
   *  a value rather than parsed back out of `note`, because the tab title renders it in the
   *  browser's own zone and locale (`resetLabel`, `src/projections.ts`) and a time read out of a
   *  sentence would be a second, lossier copy of a field the event already has. */
  waitingUntil?: string;
}

/** One run at the middle altitude: which step is in flight, how far into it, what is open, and
 *  the whole step list in pipeline order. `offset` is the byte offset in the run's log that this
 *  view was built from, so a client that holds a view can ask for exactly the events it has not
 *  seen (`/events?after=<offset>`) rather than re-reading the log. */
export interface RunView {
  episodeId: string;
  runId: string;
  status: RunStatus;
  /** A `Stage` string, derived from the run's state and the episode's needs. */
  stage: string;
  startedAt?: string;
  finishedAt?: string;
  lastEventAt?: string;
  /** The step in flight. Carries no progress of its own: the progress is on that step's row. */
  position?: { stepId: string; startedAt: string };
  openGate?: { stepId: string; attempt: number; message: string; openedAt: string };
  failed?: { stepId: string; error: string };
  /** Which round of the review panel the run is on, and what the write phase has cost so far —
   *  read from the log's `panel_round` events and the panel's own green completion (`roundOf`,
   *  `server/runs.ts`). **Set as soon as the panel has written either record, a green round 1
   *  included;** absent only for a run whose panel has written neither, which is a first round still
   *  in flight and every run of a pipeline with no panel in it.
   *
   *  A round 1 is carried rather than withheld because the Gate page's head has to agree with the
   *  gate's own rendered message, which says "The panel is green after 1 round(s)" (Ryan's ruling,
   *  2026-10-15). The situation line stays quiet on round 1 all the same, and that rule lives in the
   *  one place the sentence is written (`roundLabel`, `src/projections.ts`) rather than in the shape
   *  of this field.
   *
   *  **It is on the run and not on a step row, because the round is a fact about the run.** Plan J's
   *  `panel` step re-runs the whole review round until every reviewer passes, so a reviewer running
   *  for the third time is indistinguishable from the first by its step id and its elapsed time
   *  alone: `tone-check for 2m 10s` is the same sentence on round 1 and on round 7. The round is
   *  what tells the two apart, and it belongs to no single step — `hand-edits-script`, `revise`, the
   *  canon review, its ledger and the six checks all run inside one round. `StepRow.iteration` is
   *  the other number and a different question: that is one loop step's count against its own cap.
   *
   *  `n` is the round the run is **in**, not the number that have finished: a `panel_round` records
   *  a round that came back red, so one of them in the log means the run is on round 2. Once the
   *  panel goes green its own `step_completed` carries the final number and the cost including that
   *  closing round, and that record is the later one (`roundExtras`, `engine/src/agent-step.ts`).
   *
   *  `costUsd` is the round's own steps summed by session maximum, which is the engine's figure and
   *  not a sum the console makes: `total_cost_usd` is cumulative per session, so `revise`'s shared
   *  session reported one figure three times on the measured run (inventory J-08) and a naive sum
   *  would have tripled it. */
  round?: { n: number; costUsd: number };
  /** Every step of the pipeline definition, in pipeline order, overlaid with the log. */
  steps: StepRow[];
  /** The pipeline the run recorded on its `run_started` set beside the pipeline the console built
   *  for the same episode just now: `name`, `hash` and `engineVersion` are the log's own (absent
   *  when the log did not record them), `hashNow` is the hash of the pipeline the code builds
   *  today, and `changed` is the answer to "is this run older than the code" — true only when the
   *  log recorded a hash and it differs from `hashNow`, marked the way `PromptAtRun.changed`
   *  marks a prompt that was edited after the run read it. */
  pipeline: { name: string; hash?: string; engineVersion?: string; hashNow: string; changed: boolean };
  worker?: WorkerInfo;
  offset: number;
  /** The last lines of `<runId>.worker.log` — the worker's own account of how the segment ended —
   *  carried only for a run whose status is "crashed", and absent when the file does not exist.
   *  A `run()` that rejected removes its lock in the `finally`, so this file is the whole of the
   *  explanation for that crash and the run log has no entry for it at all (ruling F-09). */
  workerExit?: string;
  /** Set when the store could not read this run's log to its end: "this run's log could not be
   *  read past byte N: <message>". Every other field of the view is then derived from the bytes
   *  before N — a view frozen at the bad byte, which the page says rather than hides. */
  logError?: string;
}

/** One event of a run's log on the wire: the engine's `Event` without its `runId`, which every
 *  event of one log repeats, and with `kind` as a plain string for the reason the file header
 *  gives. Named rather than inlined because two things carry it — the `EventBatch` a client tails
 *  with, and the `WhatHappenedContext` the troubleshooter reads. */
export interface WireEvent {
  ts: string;
  stepId?: string;
  kind: string;
  payload: Record<string, unknown>;
}

/** A slice of a run's log, with the byte offset to resume from. The console's clients never read
 *  a log from the start twice: they hold the offset the last batch returned and ask for what has
 *  been appended since. */
export interface EventBatch {
  events: WireEvent[];
  offset: number;
}

/** Where one bible file stands, derived from four things and nothing else: its `BIBLE_FILES` row,
 *  its `Production/setup/<key>/answers.md`, the latest log under
 *  `Production/setup/<key>/runs/` and the lock beside that log.
 *
 *  **The file's own presence on disk is not one of the four**, deliberately: a bible file can be on
 *  disk before anybody is interviewed about it. `initScaffold` writes the two `scaffold` files with
 *  the show itself, an `importFrom` copies whatever rows the source show happens to have, and a
 *  `default` file's house template is written before its first gate opens. So a file existing says
 *  nothing about whether its interview has happened. The state is the interview's, not the file's.
 *
 *  The nine, in the order an interview passes through them. `pending`: nothing has happened —
 *  there is no run and no answer saved. `answering`: answers are on disk and the writer has not
 *  been started. `running`: a worker is holding the file's latest run. `gate`: the run is parked
 *  at its gate, waiting for one of the four answers. `approved`, `imported` and
 *  `written-by-author` are the three ways an approval is recorded, told apart by the notes on the
 *  approving `gate_answered` — nothing, "imported from <path>", or "the author writes this file" —
 *  so a file approved from the terminal reads the same as one approved from the browser.
 *  `stalled`: the gate was rejected its maximum ten times and the file on disk is the last
 *  revision the fix agent made, which is the author's to finish. `failed`: anything else that
 *  ended badly — the writer agent failed, or the run crashed with no worker holding it.
 *
 *  There is no `crashed` member, because a crash is a fact about a run and not about a file: the
 *  row says `failed` and `BibleFileView.run.status` says `crashed`, which is what lets the page
 *  offer "start again" with the worker's own account beside it. */
export type BibleState =
  | "pending" | "answering" | "running" | "gate"
  | "approved" | "imported" | "written-by-author"
  | "stalled" | "failed";

/** One row of the Bible view: one of the fifteen files `BIBLE_FILES` names, with where its
 *  interview stands and how much of its form is filled in.
 *
 *  `key`, `file`, `mode` and `purpose` are the engine's table, not the show's, so the rows are the
 *  same fifteen for every show. `mode` decides what the row can do: an `interview` file has
 *  questions and a writer, a `default` file has a house template and a gate over it, and a
 *  `scaffold` file has neither — the pipeline fills it, there is nothing to interview and no run
 *  can be started for it, which is why a scaffold row stays `pending` for the life of the show.
 *
 *  `runId` and `attempt` are the file's latest run and the attempt its gate is open at, absent for
 *  a file that has never run. `attempt` is what an answer carries back as `expectedAttempt`, which
 *  is the protection against a tab left open across a rejection. `questions` is how many the
 *  file's canon template asks (nine for `world-overview`, zero for the three default and two
 *  scaffold files) and `answered` how many have a real answer — not blank — so the rail can show
 *  "4 of 9" without fetching every file's answers. */
export interface BibleRow {
  key: string;
  /** The file, relative to the show root, with the show's own canon directory in it. */
  file: string;
  mode: "interview" | "default" | "scaffold";
  /** One sentence from `BIBLE_FILES`: what this file is for. Shown before the questions. */
  purpose: string;
  state: BibleState;
  runId?: string;
  attempt?: number;
  questions: number;
  answered: number;
}

/** One bible file at the altitude the Bible page draws: its row, its questions with whatever is
 *  answered, the gate's message when a gate is open, the file itself, and its latest run.
 *
 *  `questionsList` is the canon template's questions in template order joined to the answers on
 *  disk by heading — one textarea per entry, with `answer` as the prefill and `""` for a question
 *  nobody has answered. `prior` says those answers came from an earlier sitting rather than from
 *  this one, which is what lets the form say so: it is `BibleRow.answered > 0`, so it is true when
 *  at least one of the template's headings has a **non-blank** answer on disk, and false for an
 *  `answers.md` that holds nothing but `(blank)` sections — which is the right answer for a form
 *  deciding whether to tell the author their earlier work is being offered back.
 *  `content` is the file's text when it is readable, because the gate shows the whole file as the
 *  terminal prints it whole — `GET bible/:key/file` serves the same bytes for a raw view. */
export interface BibleFileView extends BibleRow {
  questionsList: { heading: string; question: string; answer: string }[];
  gateMessage?: string;
  content?: string;
  run?: SetupRunView;
  prior: boolean;
  /** The notes on the approving `gate_answered`, when this file's latest run was approved and
   *  carried any — `"imported from <path>"` for an import, `"the author writes this file"` for "I
   *  will write it myself", and absent for an ordinary approval, which records none.
   *
   *  Carried because the approved panel's sentence for an imported file promises the source path
   *  ("approved with that path in the log") and had no field to read it from: the three approved
   *  states are told apart on the server by exactly this string, and the one state whose note
   *  carries information the sentence cannot restate is `imported`. Omitted rather than empty, so a
   *  client can tell "approved with no notes" from "approved with notes nobody read". */
  note?: string;
}

/** One setup run as the Bible page draws it: a projection over `bibleFilePipeline`'s own
 *  description and the run's log, and **not** the episode's `RunView`.
 *
 *  A bible file's pipeline is one or two steps — `write` then `gate` for an interviewed file, the
 *  gate alone for a default one — so the episode's sixty-eight-step view would describe a setup
 *  run as an episode with every step pending (inventory §4.3). `status` is derived by the same
 *  ladder `RunView.status` is, so a bible run and an episode run cannot come to disagree about
 *  what "crashed" means: it is a run whose log stops mid-step with no live worker holding its
 *  lock. `gate` is the open gate's attempt and message; `error` is the failed step's message;
 *  `offset` is the byte offset in the log this view was built from, so a client can ask for
 *  exactly the events it has not seen. */
export interface SetupRunView {
  runId: string;
  status: "none" | "running" | "waiting" | "failed" | "completed" | "crashed";
  /** The file's steps, four fields each. `note` is the engine's reason for a step waiting on
   *  something that is not the author — in a bible run that is the `write` step asleep until a
   *  usage limit resets (`step_waiting`), which is the one thing the "the writer is working"
   *  panel could otherwise show for twenty minutes without explaining. */
  steps: { id: string; status: string; startedAt?: string; note?: string }[];
  gate?: { attempt: number; message: string };
  error?: string;
  offset: number;
  /** How many times this file's gate may be rejected before the run fails `rejected <n> times`,
   *  read off the gate step's own description (`describePipeline`) and absent for a pipeline whose
   *  gate declares no cap.
   *
   *  Carried because the page draws "attempt 3 of 10" and had the 10 typed into it: a cap the
   *  client holds as a literal is a number that silently stops being the one the engine enforces.
   *  The view and the worker build the pipeline from the same factory with the same entry, so this
   *  is the cap the author's next rejection will actually be counted against. */
  maxAttempts?: number;
}

/** What the server pushes over its one SSE channel. Each message is a notice, not a payload: a
 *  "run" message says a log grew and to what offset, leaving the client to fetch the bytes it is
 *  missing, and an "episodes" message says some episode's status changed and the Board should
 *  re-read. "hello" is sent once, first, so a client knows the channel is open and who it is
 *  talking to.
 *
 *  **`show` is on every notice, and it is load-bearing.** One channel carries the notices of every
 *  registered show, and the two shows this console was built against both hold an episode called
 *  `s02e01`: without the key, a Board watching one show would refetch on the other show's every
 *  heartbeat and a Run page would tail a log that is not the one it is drawing (ruling H-12). The
 *  channel stays one stream rather than one per show because a client that is looking at two shows
 *  in two tabs should still cost one connection.
 *
 *  `hello` carries the list and not one name, because the list is what the Shows page draws and
 *  what tells a client which shows refuse a POST before it offers a button that would be refused.
 *  The `setup` variant is the interview's runs, written by Task 5's setup worker; it is declared
 *  here from the start so the client's parser accepts it before anything publishes one.
 *
 *  **`hello` is not sent only once.** It is sent when the stream opens and again whenever the set
 *  of shows the server holds **grows** — which happens when a show is created through
 *  `POST /api/shows` while a stream is open. Without the second `hello` the one path Plan H exists
 *  for froze: the New-show form navigates client-side, so the same `EventSource` survives into the
 *  new show's Bible page, and a stream that had taken its subscriptions at open held none to the
 *  new show's store. The author watched `write · running` for a twenty-minute writer run and saw
 *  nothing when the gate opened. `failed` carries the registry entries the console could not load,
 *  so an unloadable show reaches the Shows page rather than only stderr. */
export type SseMessage =
  | { type: "run"; show: string; episodeId: string; runId: string; offset: number }
  | { type: "episodes"; show: string }
  | { type: "setup"; show: string; key: string; runId: string; offset: number }
  | { type: "file"; show: string; episodeId: string; runId: string; path: string; hash: string }
  | { type: "hello"; operator: string; shows: { key: string; showName: string; readOnly: boolean }[]; failed: FailedShow[] };

/** One file (or one directory of files) a gate refers to, as a url the artifact route serves.
 *
 *  `kind` says how to render it and `label` is what the operator sees. `url` is what the client
 *  fetches; `listUrl` is set when `url` names a **directory**, and it is the address whose JSON
 *  listing enumerates the files to render, each of them at `url` + "/" + the entry's name. The
 *  two are the same string, because one route serves both a file and a listing — so the presence
 *  of `listUrl` is the client's one unambiguous test for "this artifact is a directory", rather
 *  than it having to infer that from `kind`. */
export interface GateArtifact {
  kind: "markdown" | "audio" | "video" | "images" | "diff" | "json" | "text";
  label: string;
  /** The show-relative path the url serves, for the editor's address and for matching a `file`
   *  message. */
  path: string;
  url: string;
  listUrl?: string;
}

/** One markdown artifact of an open gate, as the editor reads it: the text and the sha256 hex of
 *  the bytes on disk. The hash goes back as `baseHash` on the write, so a save against a file
 *  that changed underneath the editor is refused (409) rather than silently overwriting it. */
export interface FileRead { path: string; text: string; hash: string }
/** The answer to a write: the hash of what is now on disk, which is the next write's `baseHash`. */
export interface FileWritten { path: string; hash: string; bytes: number }

/** What the script editor's marks legend is built from (spec 2026-12-26 §5.6): every cast entry a
 *  `[TAG]` may name, the show's fx presets by name, and the authored-pause range. `tag` is the
 *  entry's display name in caps — what the attribution law and the tts-script agent match on.
 *  `main` marks a member of `audio.mainCast`, and the list is main cast first in config order,
 *  then the rest by tag. The narrator is never listed: untagged means narrator. */
export interface ScriptMarks {
  speakers: { tag: string; name: string; main: boolean }[];
  /** `about` is the preset's note from `audio.fxPresetNotes` (spec §5.2), present only when the
   *  show has a non-empty note for that preset — never an empty string, never a key holding `undefined`. */
  presets: { name: string; chain: string; about?: string }[];
  pauseRange: [number, number];
  /** Sentences about the config this answer was built from (spec 2026-12-26 §5.6). When
   *  `showrunner.json` did not load, the first is "showrunner.json did not load, so this is the
   *  table from startup: <message>" and the startup config's `warnings` follow it; when it loaded,
   *  this is that load's `warnings`. `[]` when there is nothing to say. Always an array. */
  notices: string[];
}

/** One thing the script names that the show does not know (spec 2026-12-26 §5.7). `line` is the
 *  1-based line of the paragraph that carries the mark. A speaker finding is a tag that is not a
 *  ready speaker — `why: "no-entry"` when the cast index resolves nothing (`name` is the tag in
 *  title case), `why: "no-voice"` when it resolves an entry that does not speak or has no LOCKED
 *  voice (`name` is the entry's display name) — and that no outline `## Cast` line tagged
 *  `speaks` declares; a preset finding names no key of `audio.fxPresets`. */
export type ScriptFinding =
  | { kind: "speaker"; why: "no-entry" | "no-voice"; tag: string; name: string; line: number;
      /** On `"no-entry"` only: the name of the one index entry whose slugged name ends with the
       *  tag's slug (`[PIM]` → "Dock Hand Pim"); absent when no entry or more than one does, and
       *  never on `"no-voice"` (spec §5.7, 2026-12-28). A hint only; `castKey` is unchanged. */
      suggest?: string }
  | { kind: "preset"; preset: string; tag: string; line: number; presets: string[] };
export interface ScriptCheck {
  findings: ScriptFinding[];
  /** Sentences about the config the check read (spec 2026-12-26 §5.6), by the same rule as
   *  `ScriptMarks.notices`: when `showrunner.json` did not load, "showrunner.json did not load, so
   *  this is the table from startup: <message>" followed by the startup config's `warnings`; when it
   *  loaded, that load's `warnings`. `[]` when there is nothing to say, and `[]` on every early
   *  return (no open script gate, an unreadable script, a throw while finding). Always an array. */
  notices: string[];
}

/** Everything the Gate page draws: the question the gate is asking, the files it is asking about,
 *  and the evidence the pipeline gathered before it asked.
 *
 *  `attempt` is load-bearing and not decoration. The showrunner answers the attempt they read,
 *  and the answer carries that number back as `expectedAttempt`, so an answer written against a
 *  message that a rejection has since superseded is refused by the engine rather than applied to
 *  a newer ask nobody read. `verdicts` are the verdict-shaped step results of this run, by step
 *  id; `rejections` is every note the gate has already been rejected with, oldest first;
 *  `maxAttempts` is the gate's cap from the pipeline definition, absent for a gate with none. */
export interface GateView {
  episodeId: string;
  runId: string;
  stepId: string;
  attempt: number;
  openedAt: string;
  /** What this gate is for and what approve and reject do: the engine's own standing sentence for
   *  this gate (`GateStep.purpose`), the same wording for every show and for every run, which the
   *  Gate page prints under its "what the gate is about" heading above the artifacts (Ryan's
   *  ruling, 2026-11-06).
   *
   *  **Filled from the pipeline and never from the run's log.** `gateView` reads it off the
   *  described gate step, so a run logged before the field existed still shows today's wording,
   *  and an edit to the engine's text changes what an already-open gate prints. The log carries
   *  only `message` below, which is the show's own prompt rendered against this run. */
  purpose: string;
  /** The gate's rendered message — several paragraphs of prose, which is why the Board's row
   *  carries the gate's identity and not this. */
  message: string;
  artifacts: GateArtifact[];
  verdicts: Record<string, unknown>;
  rejections: string[];
  /** What the gate's own checker flagged for a human glance: the `WARN `-prefixed stdout/stderr
   *  lines (prefix stripped) that the gate's warning step logged in its most recent window —
   *  `validate-manifest`'s for `casting-gate`, per the table in `server/gates.ts`. Latest window
   *  only, so a rejected-and-rebuilt manifest's old warnings never leak into the new attempt.
   *  Empty for a gate with no warning step, and for a run whose checker flagged nothing. */
  warnings: string[];
  maxAttempts?: number;
  /** How many rounds the review panel took to come back green, and what those rounds cost — the
   *  same `{ n, costUsd }` the run's view carries (`RunView.round`), read off the same log by the
   *  same function (`roundOf`, `server/runs.ts`). Absent only for a gate no panel precedes, which is
   *  every gate but `script-gate`; **a `script-gate` whose panel went green on its first round
   *  carries `{ n: 1, costUsd }`** rather than nothing, because the head and the message have to
   *  agree (Ryan's ruling, 2026-10-15).
   *
   *  **It is on the gate view because the gate opens only on a green panel** (Plan J, ruling 7), so
   *  "how many rounds did this take and what did it cost" is the question that stands beside "which
   *  attempt am I answering" — and the Gate page prints both in the head, above the fold. The gate's
   *  own rendered message says the same two numbers in words ("The panel is green after 3 round(s)
   *  ($19.4812 of review and revision)"), and they agree because both are read from the log through
   *  `roundExtras` (`engine/src/agent-step.ts`) rather than each counting for itself. */
  round?: { n: number; costUsd: number };
  /** The earlier gates of this run the showrunner may go back to from this one: every gate upstream
   *  of the open gate whose last answer is an approval, in pipeline order, with the engine's standing
   *  purpose so the select can say what each gate is for. Empty at the first gate of a run
   *  (spec 2026-12-09 §4.3). */
  returnable: { stepId: string; purpose: string }[];
  /** The gate's markdown artifacts that have changed on disk since the step that last wrote them, as
   *  `handEdits` (engine/src/provenance.ts) answers it from this run's log: the file, and the step
   *  whose recorded output hash it no longer matches. The page prints one line per entry beside the
   *  artifact, so an edit made after the review panel's last verdict is on the page and not only in
   *  the log. Empty when nothing was edited (spec 2026-12-09 §4.3, §5.3). */
  handEdits: { path: string; recordedBy: string }[];
}

/** One prompt file an agent step ran, as the run recorded it and as it stands on disk now.
 *  `hashAtRun` is the sha256 the engine logged on that step's `agent_query`; `hashNow` is the
 *  sha256 of the same file today, or null when the file is gone. `changed` is the answer to "did
 *  someone edit the prompt after this run read it", which is the first question to ask about a
 *  run that behaved unlike its neighbours. */
export interface PromptAtRun {
  stepId: string;
  promptFile: string;
  hashAtRun: string;
  hashNow: string | null;
  changed: boolean;
}

/** What the troubleshooter is handed before it is asked anything: the pipeline as a document, the
 *  run at the middle altitude, the run's events with the chatter collapsed, the prompts by hash,
 *  and every file the run wrote.
 *
 *  `events` is collapsed rather than complete because a render writes a `script_line` per second
 *  and a loop a `step_progress` per iteration: a whole log would be mostly chatter, and the
 *  chatter would crowd out the events that say what happened. The last fifty lines of a step are
 *  the ones that carry its failure, and only the last progress of a step says how far it got. */
export interface WhatHappenedContext {
  pipeline: PipelineDescription;
  /** The hash of the pipeline above — the one the code builds today. The run's own recorded hash
   *  is `run.pipeline.hash`, and the two differing is the "this run has steps the code does not"
   *  answer, which is the question a troubleshooter would otherwise have to guess at. */
  pipelineHashNow: string;
  run: RunView;
  events: WireEvent[];
  prompts: PromptAtRun[];
  /** Every path named by any `outputHashes` the run recorded, sorted and without repeats. */
  outputs: string[];
}
