import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { EpisodeRow, SlateRow } from "../../shared/types.js";
import { getJson, post, showHref, showPath, useConsole, useNow, useShowKey } from "../api.js";
import { clip, elapsed, firstLine, quietRow, readOnlyLine, runSituation, showLabel, showReadFailure, stageLabel } from "../projections.js";
import { NewEpisode } from "../components/NewEpisode.js";
import { SituationLine } from "../components/SituationLine.js";

/** The Board: one row per episode, and the one question it answers is which of them wants the
 *  showrunner.
 *
 *  Everything on a row comes from `EpisodeRow` (`shared/types.ts`), which is deliberately the one
 *  shape that can be built without opening a run: the Board is the page that is left open on a
 *  tablet, and it re-reads every episode of the show on every change notification.
 *
 *  **A read-only show draws no Launch button, no Continue button and no New-episode form, and one
 *  line in their place naming the key.** The server answers 403 to every POST to such a show
 *  (ruling H-03: the retired first repository and the live instance name one NAS root and one
 *  final filename, so a single write in the wrong tree overwrites a finished season), and a button
 *  that is offered and then refused teaches the operator that the console has a move it does not
 *  have. `readOnly` arrives on the same `ShowInfo` this page already reads `episodesDir` from, so
 *  knowing costs no request.
 *
 *  **A show whose episodes could not be read at all is one row and not a 500.** The server catches
 *  per show and yields a single row with an empty id carrying the reason (ruling H-14), and this
 *  page draws that row as the sentence it is — no stage chip, no status, no action — because there
 *  is no episode behind it to act on and an empty title beside a blank chip would be a Board
 *  saying nothing about a show that is missing.
 *
 *  An episode whose directory carries an `archive.json` marker and no run logs is drawn at the
 *  marker's stage with an "archived" chip and the marker's one line, no reasons beside it, and no
 *  launch button. Season 1 was made by console v1, has no run logs and no `premise.md`, and would
 *  otherwise read NEEDS_IDEA · no runs for ten rows.
 *
 *  **Every row carries the same situation line the Run view does** (`runSituation`,
 *  `src/projections.ts`): one subject and one sentence saying whether a worker is on that episode or
 *  it is waiting on the showrunner, and for what (Ryan's ruling, 2026-10-15). The row renders no
 *  button with it — the row's own action button is unchanged, and two buttons for one move would be
 *  two things to press — so the line's job here is the sentence: which step, how long, which gate,
 *  which error.
 *
 *  Two chips lost text to it. The status chip read "waiting on you", which the line's subject
 *  ("Needs you.") now says with the gate and its age beside it; the archived chip carried the
 *  marker's one line, which is the archived row's whole sentence. Both chips keep their colour,
 *  which is the thing a chip is better at than a sentence.
 *
 *  The stage and the gate are drawn side by side rather than one instead of the other, because
 *  they can disagree and both be right: `deriveStage` (`engine/src/stages.ts`) tests the NEEDS_
 *  rules *before* it looks at the open gate, so an episode parked at `image-gate` whose
 *  showrunner-made shots are not on disk is `NEEDS_IMAGES` **and** has a gate open at
 *  `image-gate`. A row that showed only the first would hide the answer the gate is waiting for;
 *  one that showed only the second would send the operator to a gate they cannot answer until
 *  they have made three images. */

/** What a row's status chip says, and the class that colours it. */
function statusChip(row: EpisodeRow, now: number): { text: string; className: string } {
  switch (row.status) {
    case "running": {
      const worker = row.worker;
      return {
        className: "chip chip-running",
        text: worker === undefined ? "running" : `running · pid ${worker.pid} · beat ${elapsed(worker.heartbeatAt, now)} ago`,
      };
    }
    case "waiting":
      // "waiting", not "waiting on you": the situation line under the stage chip opens with
      // "Needs you." and names the gate and how long it has been open, and a row that said both
      // would be making one claim twice (Ryan's ruling, 2026-10-15).
      return { className: "chip chip-waiting", text: "waiting" };
    case "failed":
      return {
        className: "chip chip-failed",
        text: row.failed === undefined ? "failed" : `failed · ${row.failed.stepId} — ${clip(firstLine(row.failed.error), 120)}`,
      };
    case "crashed": {
      const groups = row.worker?.groups.length ?? 0;
      return { className: "chip chip-crashed", text: `crashed${groups > 0 ? ` · ${groups} live process ${groups === 1 ? "group" : "groups"}` : ""}` };
    }
    case "completed":
      return { className: "chip chip-completed", text: "completed" };
    case "none":
      return { className: "chip chip-none", text: "no runs" };
    case "archived":
      // The marker's own line — where the finished episode is and what made it — is the archived
      // row's situation sentence, so the chip is the bare word. It was here because "archived"
      // alone leaves the operator asking which archive; the line answers that now, once.
      return { className: "chip chip-archived", text: "archived" };
    default:
      return { className: "chip", text: row.status };
  }
}

/** The reasons a NEEDS_ row is blocked, in the operator's words. The lists are on the row, not
 *  only the flags, so a row that says NEEDS_REFS names the three references that are not on disk
 *  instead of sending its reader looking for them. An archived episode's `needs` are empty by
 *  construction (`idleEpisodeRow`, `server/episodes.ts`), so an archived row prints no reasons. */
function needsLines(row: EpisodeRow, episodesDir: string): { line: string; castingLink: boolean }[] {
  const lines: { line: string; castingLink: boolean }[] = [];
  if (row.needs.ideaMissing) lines.push({ line: `premise missing — write ${episodesDir}/${row.id}/premise.md`, castingLink: false });
  if (row.needs.refsMissing.length > 0) {
    lines.push({
      line: `references missing: ${row.needs.refsMissing.map((m) => m.line).join("; ")}`,
      castingLink: row.needs.refsMissing.some((m) => m.kind === "voice"),
    });
  }
  if (row.needs.imagesMissing.length > 0) lines.push({ line: `your images missing: ${row.needs.imagesMissing.join("; ")}`, castingLink: false });
  return lines;
}

export function Board() {
  const { show, canAct, readOnly, rows, rowsError, rowsLoading, refetchRows } = useConsole();
  const showKey = useShowKey();
  const navigate = useNavigate();
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmContinue, setConfirmContinue] = useState<string | null>(null);
  const episodesDir = show?.episodesDir ?? "Episodes";

  // The season plan's unproduced rows (spec 2026-12-15). This is the Board's one fetch on mount,
  // and any failure is the same non-event as an empty slate: the route answering {rows: [], notes:
  // []} and the route being unreachable must look identical to the operator.
  const [slate, setSlate] = useState<{ rows: SlateRow[]; notes: string[] }>({ rows: [], notes: [] });
  const [preselect, setPreselect] = useState<string | null>(null);
  function refetchSlate(): void {
    getJson<{ rows: SlateRow[]; notes: string[] }>(showPath(showKey, "/slate"))
      .then(setSlate)
      .catch(() => {});
  }
  useEffect(refetchSlate, [showKey]);

  async function launch(id: string): Promise<void> {
    setBusy(id);
    setError(null);
    try {
      const { runId } = await post<{ runId: string }>(showPath(showKey, `/episodes/${encodeURIComponent(id)}/runs`), {});
      refetchRows();
      navigate(showHref(showKey, `/episodes/${id}/runs/${runId}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function continueRun(row: EpisodeRow): Promise<void> {
    if (row.runId === undefined) return;
    setBusy(row.id);
    setError(null);
    setConfirmContinue(null);
    try {
      await post(showPath(showKey, `/episodes/${encodeURIComponent(row.id)}/runs/${encodeURIComponent(row.runId)}/continue`), {});
      refetchRows();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="board">
      <div className="board-head">
        <h1>{show === null ? "the board" : `${showLabel(show)} — the board`}</h1>
        {canAct && (
          <NewEpisode
            showKey={showKey}
            episodesDir={episodesDir}
            onCreated={() => { refetchRows(); refetchSlate(); }}
            slate={slate.rows}
            preselect={preselect}
            onClose={() => { setPreselect(null); }}
          />
        )}
        {readOnly && <p className="action-reason">{readOnlyLine(showKey, "no episode is created here")}</p>}
      </div>

      {error !== null && <p className="error-line">{error}</p>}
      {rowsError !== null && <p className="error-line">could not read the episodes: {rowsError}</p>}
      {rows === null && rowsLoading && <p className="quiet">reading the show…</p>}
      {rows !== null && rows.length === 0 && <p className="quiet">no episodes yet — create one above</p>}

      <ul className="rows">
        {(rows ?? []).map((row) => {
          // The show's own read failure, before anything episode-shaped is derived from a row that
          // describes no episode.
          const failure = showReadFailure(row);
          if (failure !== undefined) {
            return (
              <li className="row row-show-error" key="show-read-failure">
                <p className="error-line">{failure}</p>
              </li>
            );
          }
          const stage = stageLabel(row.stage);
          const chip = statusChip(row, now);
          const reasons = needsLines(row, episodesDir);
          // Who holds this episode and on what, in the Run view's own words. A run asleep until a
          // Claude plan usage limit resets is folded into this sentence rather than printed under
          // the chip on a line of its own: its status chip still reads `running · pid 4821 · beat
          // 3s ago`, which is true and is the evidence that a live worker is holding the wait, and
          // the situation line's "A worker is on it," carries the engine's reason after it
          // (Plan I, and `runSituation`'s `sleepingNote`).
          const situation = runSituation(row, now);
          // Amber for a run that has gone quiet and could be moving — but never for a run asleep
          // on a usage limit, whose silence is the thing the sentence above explains (`quietRow`).
          const quiet = quietRow(row, now);
          const runHref = row.runId === undefined ? null : showHref(showKey, `/episodes/${row.id}/runs/${row.runId}`);
          return (
            <li className={`row row-${row.status}`} key={row.id}>
              <div className="row-name">
                {/* The title is the `# ` heading of the episode's outline, and `episodeTitle`
                    falls back to the id when there is no outline yet — so an episode with no
                    outline shows its id once rather than twice. */}
                {runHref === null
                  ? <span className="row-title"><span className="mono row-id">{row.id}</span> {row.title === row.id ? "" : row.title}</span>
                  : <Link className="row-title" to={runHref}><span className="mono row-id">{row.id}</span> {row.title === row.id ? "" : row.title}</Link>}
              </div>

              <div className="row-stage">
                <span className={`chip chip-stage chip-${stage.kind}`}>{stage.text}</span>
                {row.openGate !== undefined && (
                  <span className="chip chip-gate mono">{row.openGate.stepId} · attempt {row.openGate.attempt}</span>
                )}
                {/* No line for an episode that has never run: its chip already reads "no runs",
                    the brief's vocabulary gives that row no sentence, and a bold "Not started."
                    under the chip would be the same claim twice on every row of a fresh show (the
                    review of `b912b3b`, finding 1). The Run view keeps its own "Not started.",
                    because it has no chip to say it. */}
                {row.status !== "none" && <SituationLine situation={situation} status={row.status} />}
                {reasons.length > 0 && (
                  <ul className="row-needs">
                    {reasons.map((reason, i) => (
                      <li key={i}>
                        {reason.line}
                        {reason.castingLink && <> — <Link to={showHref(showKey, "/casting")}>open casting</Link></>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="row-status">
                <span className={chip.className}>{chip.text}</span>
                {row.lastEventAt !== undefined && (
                  <span className={`row-since${quiet ? " amber" : ""}`}>
                    {elapsed(row.lastEventAt, now)} since the last event
                  </span>
                )}
                {/* A log the store could not read to its end: this row is derived from the bytes
                    before the bad one and has stopped moving. Said here because the alternative is
                    a row that looks current and is not. */}
                {row.logError !== undefined && <span className="row-log-error">{row.logError}</span>}
              </div>

              <div className="row-actions">
                {row.status === "none" && canAct && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={row.needs.ideaMissing || busy !== null}
                      onClick={() => { void launch(row.id); }}
                    >
                      {busy === row.id ? "launching…" : "launch"}
                    </button>
                    {row.needs.ideaMissing && (
                      <span className="action-reason">write {episodesDir}/{row.id}/premise.md first</span>
                    )}
                  </>
                )}
                {row.status === "none" && readOnly && (
                  <span className="action-reason">{readOnlyLine(showKey, "no run is launched here")}</span>
                )}
                {/* No launch button for an archived episode. The marker says the episode was
                    finished outside the engine, and what a run over a finished episode should do
                    is Plan F's question, not a button's. */}
                {row.status === "archived" && (
                  <span className="action-reason">archived; launch is not offered</span>
                )}
                {row.status === "waiting" && runHref !== null && (
                  <Link className="btn btn-primary" to={`${runHref}/gate`}>open gate</Link>
                )}
                {row.status === "crashed" && readOnly && (
                  <span className="action-reason">{readOnlyLine(showKey, "no run is continued here")}</span>
                )}
                {row.status === "crashed" && canAct && confirmContinue !== row.id && (
                  <button type="button" className="btn btn-primary" onClick={() => { setConfirmContinue(row.id); }}>continue</button>
                )}
                {row.status === "crashed" && canAct && confirmContinue === row.id && (
                  <>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={busy !== null}
                      onClick={() => { void continueRun(row); }}
                    >
                      {(row.worker?.groups.length ?? 0) > 0 ? `kill ${row.worker?.groups.length} and continue` : "continue"}
                    </button>
                    <button type="button" className="btn" onClick={() => { setConfirmContinue(null); }}>cancel</button>
                  </>
                )}
                {runHref !== null && <Link className="btn" to={runHref}>open run</Link>}
              </div>
            </li>
          );
        })}
      </ul>

      {slate.rows.length > 0 && (
        <div className="slate-strip">
          <h2 className="slate-head">on the slate</h2>
          <ul className="slate-rows">
            {slate.rows.map((row) => (
              <li className="slate-row" key={row.id}>
                <span className="mono row-id">{row.id}</span>
                {` — "${row.title}" — ${row.status} — concept ready (${row.words} words)`}
                {canAct && (
                  <button type="button" className="btn" onClick={() => { setPreselect(row.id); }}>create</button>
                )}
              </li>
            ))}
          </ul>
          {slate.notes.map((note) => <p className="quiet" key={note}>{note}</p>)}
        </div>
      )}

      <p className="legend">
        <span className="chip chip-stage chip-needs">NEEDS something</span> blocked on your own work ·
        <span className="chip chip-stage chip-draft">DRAFT something</span> in flight or at a gate ·
        <span className="chip chip-stage chip-approved">APPROVED</span> a milestone the episode has passed
      </p>
    </div>
  );
}
