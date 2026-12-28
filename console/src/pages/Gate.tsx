import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { GateArtifact, GateView, ScriptCheck, ScriptFinding } from "../../shared/types.js";
import { ApiError, editHref, post, showHref, showPath, useApi, useConsole, useSSE, useShowKey, useTextApi } from "../api.js";
import { NO_PRESETS_LINE, composeNotesWithFlags, gateSummaryLine, goBackPreviewLines, goBackReady, readOnlyLine, standingFindings, type GoBackPreview } from "../projections.js";
import { AudioSeek } from "../components/AudioSeek.js";
import { AutoTextarea } from "../components/AutoTextarea.js";
import { ContactSheet } from "../components/ContactSheet.js";
import { Diff } from "../components/Diff.js";
import { Markdown } from "../components/Markdown.js";
import { Verdicts } from "../components/Verdicts.js";

/** The Gate page: the question, the files it is about, the evidence behind it, and the answer.
 *
 *  The attempt is the load-bearing part and the reason this page refuses to refresh itself. The
 *  showrunner answers the attempt they **read**, and the answer carries that number back as
 *  `expectedAttempt`, which the engine checks against the gate's current attempt before applying
 *  it (`engine/src/runner.ts`: "gate … is open at attempt 2, not 1"). A page that quietly swapped
 *  in a new message when the log changed would defeat that protection in the one case it exists
 *  for: a rejection that landed while this tab was open, after which an "approve" would be
 *  approving prose nobody read. So an SSE notice for this run raises a banner and changes nothing
 *  else, and a stale answer is refused by the engine and reported here as what it is.
 *
 *  **The order of the page is a ruling** (2026-10-15, at the s02e01 script gate): the artifact
 *  panes first, then the reviewers' verdict board, then the notes of previous rejections, then the
 *  answer — and **the gate's message last, behind one expander**. The page used to open on the
 *  message, which for a script gate is a sentence naming the file and then seven reviewers'
 *  verdicts as raw JSON, with the script itself below the fold. The decision is about the artifact,
 *  so the artifact is what the page opens on; the message is one click away, and its summary line
 *  carries its first sentence so the collapsed state still says what the gate is about.
 *
 *  **`casting-gate` is the ruling's inversion, applied by the ruling's own logic** (Ryan,
 *  2026-12-18, at the s02e04 casting gate: "I see nothing to review"). There the one artifact is
 *  the manifest JSON — reference, collapsed by the 2026-10-30 ruling — and the message is the
 *  production editor's casting report: the cast table, the guest debuts, the heteronym decisions,
 *  which is exactly what the gate asks the showrunner to confirm. So at `casting-gate` the message
 *  renders in full inside "what the gate is about", above the manifest's pane, and the bottom
 *  expander is not drawn at all: it would be a second copy of what is already on the page. The
 *  manifest check's `WARN` lines, which the message names only by count, come up with the view as
 *  `warnings` and get their own section above the verdict board.
 *
 *  The three banners stay above all of it, because every one of them is about *which attempt* is
 *  being answered, which is the one thing on this page that must not be scrolled past.
 *
 *  How long is between opening and answering: a gate is read on a couch, and the answer may be
 *  twenty minutes later.
 *
 *  **A read-only show renders the gate and no answer**, with one line naming the key in place of
 *  the two buttons: the server answers 403 to every POST to such a show (ruling H-03), so the
 *  gate here is a record of a question somebody else answered rather than a question addressed to
 *  this reader. Every artifact url on this page is built by the server and already carries the
 *  show (`server/gates.ts`'s `artifactUrl`), so the panes need nothing of this page's. */

/** How long the page waits before taking the operator to the run view after the engine says the
 *  gate is not open at all — long enough to read the sentence that says why. */
const REDIRECT_MS = 2_000;

/** Mixed-audio seconds per whole-file script word, measured 2026-12-16 against the three episodes
 *  the ElevenLabs engine has rendered: s02e01 7,355 words → 2685 s, s02e02 4,727 → 1682 s,
 *  s02e03 3,434 → 1258 s — 0.365 / 0.356 / 0.366 s/word, a ±1.5% spread. The count is the whole
 *  `script.md`, headers and directions included, because the calibration counted them too; retune
 *  this constant when a cast or pacing change makes finished episodes drift from the estimate
 *  (spec: docs/specs/2026-12-16-script-gate-estimate-design.md). */
const SECONDS_PER_WORD = 0.36;

/** A gate's markdown artifact: the outline, the script, the image sheet, the canon ledger. In a
 *  pane with its own scrollbar, because a script is four hundred lines and the Approve button has
 *  to stay reachable.
 *
 *  `version` changes when a `file` message names this pane's path — the editor saved it — and the
 *  pane refetches, so the gate shows the saved text without a reload: one file, one version
 *  (Ryan, 2026-10-27).
 *
 *  Compared against a ref rather than taken as this component's `key`, which is the other way to
 *  make a prop force a reread. A changed key unmounts the pane and mounts a new one, and the new
 *  one starts with `useTextApi`'s `data` at null: the text vanishes for the length of the fetch
 *  and the reader's position inside a four-hundred-line script goes with it. Refetching in place
 *  leaves the old text on screen until the new bytes arrive. `seen` starts at the first `version`,
 *  so the mount's own fetch is not immediately followed by a second one. */
function MarkdownArtifact({ url, version, audioEstimate = false }: { url: string; version: string; audioEstimate?: boolean }) {
  const file = useTextApi(url);
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    file.refetch();
  }, [version, file]);
  if (file.error !== null && file.data === null) return <p className="error-line">{file.error}</p>;
  if (file.data === null) return <p className="quiet">reading…</p>;
  // Computed in render from the pane's own bytes, so a hand-edit's refetch updates the line with
  // the text it describes. `wc -w` counting, because that is what SECONDS_PER_WORD was calibrated
  // against. An empty file gets no estimate: a made-up minimum on an empty script would be a lie.
  const words = audioEstimate ? file.data.split(/\s+/).filter(Boolean).length : 0;
  const minutes = Math.max(1, Math.round((words * SECONDS_PER_WORD) / 60));
  return (
    <>
      {audioEstimate && (
        <p className="quiet mono">
          {words.toLocaleString("en-US")} words{words > 0 ? ` · ≈${minutes} min of audio` : ""}
        </p>
      )}
      <Markdown text={file.data} className="pane" />
    </>
  );
}

/** A diff artifact — `canon-gate`'s patch. */
function DiffArtifact({ url }: { url: string }) {
  const file = useTextApi(url);
  if (file.error !== null && file.data === null) return <p className="error-line">{file.error}</p>;
  if (file.data === null) return <p className="quiet">reading…</p>;
  return <div className="pane"><Diff text={file.data} /></div>;
}

/** A json or plain-text artifact: the tts script, the publish kit. Pretty-printed when it parses
 *  as JSON, shown as it came when it does not — a file that is nearly JSON is a file whose last
 *  line is the problem, and reformatting it would hide that. */
/** A json or plain-text artifact is reference, not the thing the gate asks about — the manifest at
 *  the casting gate, the publish kit at the final gate — and several hundred lines of it above the
 *  takes was what the operator had to scroll past to reach the voices (Ryan, 2026-10-30). It opens
 *  collapsed, one click away, with its size in the summary so the click is informed. */
function TextArtifact({ url, json, label }: { url: string; json: boolean; label: string }) {
  const file = useTextApi(url);
  if (file.error !== null && file.data === null) return <p className="error-line">{file.error}</p>;
  if (file.data === null) return <p className="quiet">reading…</p>;
  let text = file.data;
  if (json) {
    try { text = JSON.stringify(JSON.parse(file.data), null, 2); } catch { /* shown as it came */ }
  }
  const lines = text.split("\n").length;
  return (
    <details className="gate-message">
      <summary>{label} — {lines} lines, collapsed</summary>
      <pre className="pane mono">{text}</pre>
    </details>
  );
}

/** The script-gate check's findings: for each, the sentence naming what the show does not know,
 *  and the two ways out — "add this character" for a speaker (a `## Cast` line tagged `speaks` in
 *  the outline, which is what the cast guard downstream reads) and "it's a typo" for either kind,
 *  which opens the script's editor. A speaker finding's sentence and button follow its `why`
 *  (spec 2026-12-26 §5.7): a `"no-entry"` tag is "not in the cast"; a `"no-voice"` tag is "in the
 *  cast but has no LOCKED voice", with a quiet line saying the casting stop will ask for the voice,
 *  because the index entry exists and the click only declares that the entry speaks here. A
 *  preset has no add: the preset table is the show's config, edited by hand. The editor link asks before leaving typed notes behind, as the artifact's edit link does.
 *  The findings are shown one row per name, not per paragraph (`standingFindings`, spec §5.7): a
 *  row whose name stands in more than one paragraph says how many. A `"no-entry"` finding that
 *  carries `suggest` names the one cast entry whose name ends with the tag's words, and offers no
 *  Add, because the fix is to tag the full name in the script, which the editor link opens. */
function ScriptFindings({ findings, editTo, canAct, disabled, notes, onAdd }: {
  findings: ScriptFinding[]; editTo: string | null; canAct: boolean; disabled: boolean; notes: string; onAdd: (name: string) => void;
}) {
  const typo = canAct && editTo !== null && (
    <Link
      to={editTo}
      onClick={(e) => {
        if (notes.trim() !== "" && !window.confirm("You have typed notes. Leave them behind and open the editor?")) e.preventDefault();
      }}
    >It's a typo — open the editor</Link>
  );
  return (
    <section className="script-check" aria-label="Unknown names in the script">
      {standingFindings(findings).map(({ finding: f, paragraphs }) => (
        <div className="finding" key={`${f.kind}:${f.tag}:${f.kind === "preset" ? f.preset : ""}`}>
          {f.kind === "speaker" ? (
            <>
              {f.why === "no-voice" ? (
                <>
                  <span>{paragraphs > 1
                    ? `The script names [${f.tag}] in ${paragraphs} paragraphs, and [${f.tag}] is in the cast but has no LOCKED voice.`
                    : `The script names [${f.tag}], who is in the cast but has no LOCKED voice.`}</span>
                  <span className="quiet">The casting stop will ask for the voice.</span>
                </>
              ) : (
                <span>{paragraphs > 1
                  ? `The script names [${f.tag}] in ${paragraphs} paragraphs, and [${f.tag}] is not in the cast.`
                  : `The script names [${f.tag}], who is not in the cast.`}</span>
              )}
              {f.suggest !== undefined && (
                <span className="quiet">The cast index has {f.suggest}: tag the full name, [{f.suggest.toUpperCase()}].</span>
              )}
              {canAct && f.suggest === undefined && (
                <button type="button" className="btn btn-small" disabled={disabled} onClick={() => { onAdd(f.name); }}>
                  {f.why === "no-voice" ? `Add ${f.name} as a speaker in this episode's cast` : `Add ${f.name} to this episode's cast`}
                </button>
              )}
              {typo}
            </>
          ) : (
            <>
              {/* An over mark with nothing after `over` carries `preset: ""` and names no preset. */}
              <span>{f.preset === ""
                ? (paragraphs > 1
                  ? `The script's over marks on [${f.tag}] name no preset, in ${paragraphs} paragraphs.`
                  : `The script's over mark on [${f.tag}] names no preset.`)
                : (paragraphs > 1
                  ? `The script names preset ${f.preset} in ${paragraphs} paragraphs, and ${f.preset} is not in audio.fxPresets.`
                  : `The script names preset ${f.preset}, which is not in audio.fxPresets.`)}</span>
              <span className="quiet">Presets: {f.presets.length === 0 ? NO_PRESETS_LINE : f.presets.join(", ")}</span>
              {typo}
            </>
          )}
        </div>
      ))}
    </section>
  );
}

export function Gate() {
  const params = useParams();
  const showKey = useShowKey();
  const episodeId = params["id"] ?? "";
  const runId = params["run"] ?? "";
  const base = showPath(showKey, `/episodes/${encodeURIComponent(episodeId)}/runs/${encodeURIComponent(runId)}`);
  const runHref = showHref(showKey, `/episodes/${episodeId}/runs/${runId}`);
  const gate = useApi<GateView>(`${base}/gate`);
  const navigate = useNavigate();
  const { canAct, readOnly } = useConsole();

  const [notes, setNotes] = useState("");
  const [flags, setFlags] = useState<Record<string, string>>({});
  // The block this page last composed into the notes, so it can be replaced rather than appended
  // to. A ref and not state: nothing renders from it, and it must be current inside the same
  // handler that just set the notes.
  const composed = useRef("");
  const [busy, setBusy] = useState<"approve" | "reject" | "go-back" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  // The hash each edited file is at, by show-relative path, as the `file` messages for this run
  // have reported it. A pane reads its own path out of this map and refetches when the string it
  // finds there changes, so one save refetches one pane and leaves the others alone.
  const [fileVersions, setFileVersions] = useState<Record<string, string>>({});
  const redirect = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The script-gate check (spec 2026-12-26 §5.7): the speakers and fx presets the script names that
  // the show does not know, asked about here, before approval, rather than failing the run at the
  // manifest step. Fetched at the script gate only; a null path is no request at all.
  const isScriptGate = gate.data?.stepId === "script-gate";
  const check = useApi<ScriptCheck>(isScriptGate ? `${base}/script-check` : null);

  useEffect(() => () => { if (redirect.current !== null) clearTimeout(redirect.current); }, []);

  // The go-back control's three inputs (spec 2026-12-09 §5.1). `preview` is the server's answer
  // for the chosen gate, null while loading. The page refetches it whenever the choice changes or
  // the gate reopens at another attempt, and clears it when the choice is cleared, so the sentence
  // under the select never describes a gate other than the one in the select.
  const [goBackTo, setGoBackTo] = useState("");
  const [revise, setRevise] = useState(false);
  const [preview, setPreview] = useState<GoBackPreview>(null);
  const attemptNow = gate.data?.attempt;
  useEffect(() => {
    if (goBackTo === "") { setPreview(null); return; }
    let live = true;
    setPreview(null);
    fetch(`${base}/go-back?to=${encodeURIComponent(goBackTo)}`)
      .then(async (res): Promise<GoBackPreview> => {
        // A non-ok answer is shown as a refusal: the route's own `{ ok: false, error }` body when
        // it sent one, and otherwise the status, so a 500's HTML is never read as a plan.
        if (res.ok) return await res.json() as GoBackPreview;
        const body: unknown = await res.json().catch(() => null);
        if (typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === false) return body as GoBackPreview;
        return { ok: false, error: `the preview answered ${res.status}` };
      })
      .then((p) => { if (live) setPreview(p); })
      .catch((err: unknown) => { if (live) setPreview({ ok: false, error: err instanceof Error ? err.message : String(err) }); });
    return () => { live = false; };
  }, [base, goBackTo, attemptNow]);
  // A refetched view can drop the chosen gate from `returnable` (the gate moved, or the target's
  // approval no longer stands), and the select would then hold a value it has no option for. The
  // choice is cleared, which clears the preview with it.
  useEffect(() => {
    if (gate.data !== null && goBackTo !== "" && !gate.data.returnable.some((g) => g.stepId === goBackTo)) setGoBackTo("");
  }, [gate.data, goBackTo]);

  // A notice, never a refetch, for the run's log: see the file header. A `file` message is the one
  // exception, and it is not an exception to the ruling — it says a file this gate is about was
  // saved through the console's own editor, which is this page's reader editing the thing they are
  // reading, not the pipeline moving underneath them. `hello` and `episodes` carry no run, so both
  // kinds are narrowed before the run is compared.
  useSSE((message) => {
    if (message.type !== "run" && message.type !== "file") return;
    if (message.show !== showKey || message.episodeId !== episodeId || message.runId !== runId) return;
    if (message.type === "run") setChanged(true);
    else {
      setFileVersions((versions) => ({ ...versions, [message.path]: message.hash }));
      // A saved script may have fixed a typo or introduced one, and a saved outline may carry a
      // cast line an "Add" from another tab wrote: either way the check is asked again.
      if (isScriptGate && (message.path.endsWith("script.md") || message.path.endsWith("outline.md"))) check.refetch();
    }
  });

  function applyFlags(next: Record<string, string>): void {
    setFlags(next);
    setNotes((current) => {
      const result = composeNotesWithFlags(current, composed.current, next);
      composed.current = result.block;
      return result.notes;
    });
  }

  function quote(text: string): void {
    setNotes((current) => (current === "" ? text : `${current.replace(/\s*$/, "")}\n${text}`));
  }

  function reload(): void {
    setChanged(false);
    setMoved(null);
    setError(null);
    gate.refetch();
  }

  async function addCastLine(name: string): Promise<void> {
    setError(null);
    try {
      await post(`${base}/cast-line`, { name });
      check.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function answer(approved: boolean): Promise<void> {
    const view = gate.data;
    if (view === null) return;
    // Approval with findings standing is allowed — the operator may know better — but it is asked
    // once, because each finding is a run that fails later at the manifest step. The count is of
    // names, the rows the page shows (`standingFindings`), not of paragraphs. The check's last
    // answer outlives a reload onto another gate (a null path keeps the old data), so it counts only
    // while the gate on the page is the script gate.
    const standing = isScriptGate ? standingFindings(check.data?.findings ?? []).length : 0;
    if (approved && standing > 0) {
      const what = standing === 1 ? "1 speaker or preset that is not ready" : `${standing} speakers or presets that are not ready`;
      if (!window.confirm(`The script still names ${what}. Approve anyway?`)) return;
    }
    setBusy(approved ? "approve" : "reject");
    setError(null);
    setMoved(null);
    try {
      await post(`${base}/gate`, {
        stepId: view.stepId, approved, notes, expectedAttempt: view.attempt,
      });
      navigate(runHref);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 409 && message.includes("is open at attempt")) {
        // Somebody — a fix agent, another tab — answered this gate while it was being read, and
        // the engine refused an answer written against the superseded message. The number in its
        // message is the attempt that is now open.
        const which = /is open at attempt (\d+)/.exec(message)?.[1];
        setMoved(`the gate moved to attempt ${which ?? "a later one"} — read it again`);
        setChanged(false);
        gate.refetch();
      } else if (status === 409 && message.includes("is not open")) {
        setGone(`${message} — taking you to the run`);
        redirect.current = setTimeout(() => { navigate(runHref); }, REDIRECT_MS);
      } else {
        setError(message);
      }
    } finally {
      setBusy(null);
    }
  }

  async function goBack(): Promise<void> {
    const view = gate.data;
    if (view === null || goBackTo === "") return;
    setBusy("go-back");
    setError(null);
    setMoved(null);
    try {
      await post(`${base}/go-back`, { from: view.stepId, to: goBackTo, notes, revise, expectedAttempt: view.attempt });
      navigate(runHref);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 409 && message.includes("is open at attempt")) {
        // The same mistake the answer path recognises (spec 2026-12-09 §5.2): the go-back was
        // written against an attempt that has since been superseded.
        const which = /is open at attempt (\d+)/.exec(message)?.[1];
        setMoved(`the gate moved to attempt ${which ?? "a later one"} — read it again`);
        setChanged(false);
        gate.refetch();
      } else if (status === 409 && message.includes("is not open")) {
        setGone(`${message} — taking you to the run`);
        redirect.current = setTimeout(() => { navigate(runHref); }, REDIRECT_MS);
      } else {
        setError(message);
      }
    } finally {
      setBusy(null);
    }
  }

  if (gate.data === null) {
    return (
      <div className="gate">
        <h1><Link className="link-plain" to={runHref}>◂ the run</Link> the gate</h1>
        {gate.loading && <p className="quiet">reading the gate…</p>}
        {gate.status === 404 && <p className="notice-line">no gate is open on this run. <Link to={runHref}>back to the run</Link></p>}
        {gate.error !== null && gate.status !== 404 && <p className="error-line">{gate.error}</p>}
      </div>
    );
  }

  const view = gate.data;
  const imagesArtifact = view.artifacts.find((a) => a.kind === "images");
  // What the collapsed message says about itself: its first line, which every gate template makes
  // the sentence naming what is ready and where ("Script drafted: Episodes/s02e01/script.md").
  const messageSummary = gateSummaryLine(view.message);
  // The casting gate's message is the review material (see the file header), so it renders inside
  // "what the gate is about" and the bottom expander is not drawn.
  const messageUpTop = view.stepId === "casting-gate";

  return (
    <div className="gate">
      <div className="gate-head">
        <h1>
          <Link className="link-plain" to={runHref}>◂ the run</Link>{" "}
          <span className="mono">{view.stepId}</span>
        </h1>
        <div className="gate-meta mono">
          {view.episodeId} · attempt {view.attempt}{view.maxAttempts !== undefined ? ` of ${view.maxAttempts}` : " (no cap)"}
          {/* How many rounds the review panel took to come back green and what they cost. It sits
              beside the attempt because `script-gate` opens only on a green panel (Plan J, ruling
              7), so "how many rounds did this take" is the question that stands next to "which
              attempt am I answering" — and the head is the part of this page the ruling of
              2026-10-15 keeps above the fold. Four decimals, which is the format the console
              already prints a money figure in (`src/pages/WhatHappened.tsx`). Absent for every gate
              no panel precedes, which reads exactly as it did before Plan J. */}
          {view.round !== undefined && ` · round ${view.round.n} · $${view.round.costUsd.toFixed(4)}`}
          {" · "}opened {view.openedAt.slice(0, 19).replace("T", " ")}
        </div>
      </div>

      {moved !== null && (
        <div className="banner banner-amber">
          <strong>{moved}</strong>
          <span> Your answer was refused, not applied. What this page is showing you is attempt {view.attempt}.</span>
        </div>
      )}
      {changed && moved === null && (
        <div className="banner">
          <span>this run has written to its log since you opened the gate — the message here is still attempt {view.attempt}</span>
          <button type="button" className="btn btn-small" onClick={reload}>reload the gate</button>
        </div>
      )}
      {gone !== null && <div className="banner banner-amber"><strong>{gone}</strong></div>}

      <section className="gate-artifacts">
        <h2>what the gate is about</h2>
        {/* The engine's standing sentence for this gate, printed before the artifacts because the
            heading above it promised exactly this and delivered only files (Ryan's ruling,
            2026-11-06, at s02e01's canon gate). Omitted when empty, which is only a gate the
            pipeline no longer declares. */}
        {view.purpose !== "" && <p className="gate-purpose">{view.purpose}</p>}
        {messageUpTop && <Markdown text={view.message} className="pane" />}
        {view.artifacts.length === 0 && (
          <p className="quiet">
            this gate names no artifacts — the table in <span className="mono">server/gates.ts</span> is keyed on the
            gate's step id, so a renamed gate shows an empty list rather than the wrong file
          </p>
        )}
        {view.artifacts.map((artifact) => {
          const edit = view.handEdits.find((h) => h.path === artifact.path);
          return (
            <div className="artifact" key={`${artifact.kind}:${artifact.url}`}>
              <div className="artifact-head">
                <span className="artifact-kind">{artifact.kind}</span>
                <span className="artifact-label mono">{artifact.label}</span>
                {edit !== undefined && (
                  <span className="action-reason hand-edited">
                    edited after {edit.recordedBy} wrote it — the review panel did not see this version
                  </span>
                )}
                {artifact.listUrl === undefined && (
                  <a className="btn btn-small" href={artifact.url} download>download</a>
                )}
                {/* Editable from the gate it is being read at (Ryan's ruling, 2026-10-27), and only
                    where this console may write: a read-only show refuses the editor's POST the way
                    it refuses the answer (ruling H-03), so offering the link there would be
                    offering a button that is refused.

                    The link asks first when the notes box has words in it. Opening the editor is an
                    in-app navigation that unmounts this page, and the notes for a rejection or a
                    go-back exist nowhere but that box until the answer is posted — so the operator
                    who types three paragraphs and then clicks edit to look at the line they are
                    describing would lose all of it with nothing to fire on. */}
                {artifact.kind === "markdown" && canAct && (
                  <Link
                    className="btn btn-small"
                    to={editHref(showKey, episodeId, runId, artifact.path)}
                    onClick={(e) => {
                      if (notes.trim() !== "" && !window.confirm("You have typed notes. Leave them behind and open the editor?")) e.preventDefault();
                    }}
                  >edit</Link>
                )}
              </div>
              {artifact.kind === "markdown" && <MarkdownArtifact url={artifact.url} version={fileVersions[artifact.path] ?? ""} audioEstimate={view.stepId === "script-gate"} />}
              {artifact.kind === "diff" && <DiffArtifact url={artifact.url} />}
              {(artifact.kind === "json" || artifact.kind === "text") && <TextArtifact url={artifact.url} json={artifact.kind === "json"} label={artifact.label} />}
              {artifact.kind === "audio" && <AudioSeek src={artifact.url} label={artifact.label} />}
              {artifact.kind === "video" && (
                <video className="artifact-video" src={artifact.url} controls preload="metadata" />
              )}
              {artifact.kind === "images" && artifact.listUrl !== undefined && (
                <ContactSheet
                  url={artifact.url}
                  listUrl={artifact.listUrl}
                  flags={flags}
                  onFlagsChange={applyFlags}
                />
              )}
              {artifact.kind === "images" && artifact.listUrl === undefined && (
                <p className="error-line">this images artifact names a file rather than a directory, which the gate table should never produce</p>
              )}
            </div>
          );
        })}
      </section>

      {/* The check's notices (spec §5.6): a showrunner.json that did not load, or a value the
          loader dropped, said as quiet lines above the findings, with findings or without. */}
      {isScriptGate && check.data !== null && check.data.notices.map((n) => <p key={n} className="quiet">{n}</p>)}
      {isScriptGate && check.data !== null && check.data.findings.length > 0 && (
        <ScriptFindings
          findings={check.data.findings}
          editTo={(() => {
            const script = view.artifacts.find((a) => a.kind === "markdown" && a.path.endsWith("script.md"));
            return script === undefined ? null : editHref(showKey, episodeId, runId, script.path);
          })()}
          canAct={canAct}
          disabled={busy !== null}
          notes={notes}
          onAdd={(name) => { void addCastLine(name); }}
        />
      )}

      {/* The checker's own flags, one line each, exactly as it printed them minus the WARN
          prefix: at the casting gate these are `validate-manifest`'s "worth a glance" lines —
          52 at s02e04 — which until 2026-12-18 lived only in the run log. Mono and scrollable
          for the same reason the message's container is; absent entirely when the checker
          flagged nothing, so every other gate reads as it always did. */}
      {view.warnings.length > 0 && (
        <section className="gate-warnings">
          <h2>what the manifest check flagged</h2>
          <div className="gate-message-scroll">
            <pre className="pane mono">{view.warnings.join("\n")}</pre>
          </div>
        </section>
      )}

      <section className="gate-verdicts">
        <h2>what the reviewers found</h2>
        <Verdicts verdicts={view.verdicts} onQuote={quote} />
      </section>

      {view.rejections.length > 0 && (
        <section className="gate-rejections">
          <h2>what you have already said about this one</h2>
          <ol className="rejection-list">
            {view.rejections.map((note, i) => (
              <li key={i}><span className="quiet mono">attempt {i + 1}</span><div className="rejection-note">{note}</div></li>
            ))}
          </ol>
        </section>
      )}

      <section className="gate-answer">
        <h2>your answer</h2>
        {imagesArtifact !== undefined && (
          <p className="quiet">
            flagging a shot above writes a line into the notes, which is what the fix agent reads. Blank reasons mean
            "redo".
          </p>
        )}
        <label htmlFor="gate-notes">notes</label>
        <AutoTextarea
          id="gate-notes"
          value={notes}
          onChange={setNotes}
          placeholder="what is wrong, in the words the fix agent should act on. Required to reject or go back; optional to approve."
          rows={4}
        />
        <div className="action-row">
          {readOnly && <span className="action-reason">{readOnlyLine(showKey, "this gate is read here and answered where the show is writable")}</span>}
          {canAct && (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-big"
                  disabled={busy !== null || gone !== null}
                  onClick={() => { void answer(true); }}
                >
                  {busy === "approve" ? "approving…" : `approve attempt ${view.attempt}`}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-big"
                  disabled={busy !== null || gone !== null || notes.trim() === ""}
                  onClick={() => { void answer(false); }}
                >
                  {busy === "reject" ? "rejecting…" : `reject attempt ${view.attempt}`}
                </button>
                {notes.trim() === "" && <span className="action-reason">a rejection needs notes — the fix agent has nothing else to go on</span>}
              </>
          )}
        </div>
        {canAct && view.returnable.length > 0 && (() => {
          const ready = goBackReady({ to: goBackTo, notes, preview });
          return (
            <div className="go-back">
              <h3>go back</h3>
              <p className="quiet">
                Close this gate without answering it and reopen an earlier one. The steps between run again, and the gates between are asked again on the way forward, each with your earlier answer shown.
              </p>
              <label htmlFor="go-back-to">to</label>
              <select id="go-back-to" value={goBackTo} disabled={busy !== null || gone !== null} onChange={(e) => { setGoBackTo(e.target.value); }}>
                <option value="">choose a gate…</option>
                {view.returnable.map((g) => <option key={g.stepId} value={g.stepId}>{g.stepId} — {g.purpose}</option>)}
              </select>
              <label className="go-back-revise">
                <input type="checkbox" checked={revise} disabled={busy !== null || gone !== null} onChange={(e) => { setRevise(e.target.checked); }} />
                {" "}revise with the writer and the review panel first
              </label>
              <p className="quiet">
                Unchecked, the gate reopens as it is and you edit in place. Checked, your notes go to that gate's fix agent and its re-run set before it reopens.
              </p>
              {preview !== null && preview.ok && (
                <p className="quiet go-back-preview">
                  these run again: {preview.reset.length === 0 ? "nothing — none of them has run" : preview.reset.join(", ")}
                  {preview.crossedGates.length > 0 && <>. these gates are asked again on the way forward, each with your earlier answer shown: {preview.crossedGates.join(", ")}</>}
                </p>
              )}
              {goBackPreviewLines(preview).map((line) => <p key={line} className="quiet">{line}</p>)}
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-big"
                  disabled={busy !== null || gone !== null || !ready.ok}
                  onClick={() => { void goBack(); }}
                >
                  {busy === "go-back" ? "going back…" : `go back to ${goBackTo === "" ? "…" : goBackTo}`}
                </button>
                {!ready.ok && <span className="action-reason">{ready.reason}</span>}
              </div>
            </div>
          );
        })()}
        {error !== null && <p className="error-line">{error}</p>}
      </section>

      {/* The gate's message, last and collapsed: the ruling of 2026-10-15, made at the s02e01
          script gate, where this page opened on seven reviewers' verdicts as raw JSON and the
          script was below the fold. The artifact is what the decision is about; the message is the
          log-like text that says which artifact and what the reviewers made of it, and it is one
          click away rather than in the way.

          A native `details` and no state of this page's: the reader's own toggle is the browser's
          to remember, and React patches `open` only when the rendered value changes — which it
          does not do on an SSE notice, the one thing that re-renders this page (the file header's
          "a notice, never a refetch"). **Open for a gate with no artifact at all, and at `canon-gate` whatever its artifacts** (the exception is explained below), so a gate
          whose step id the artifact table does not know still shows its message without a click.

          The summary carries the message's first line (`gateSummaryLine`), because a collapsed
          expander that said only "the gate's message" would hide the one sentence naming what is
          ready. The scrolling container inside it is what keeps a message with four-hundred-column
          verdict JSON from scrolling the whole page sideways. */}
      {/* Open at `canon-gate` as well, because there the message *is* the content — the librarian's
          account of the canon edits it proposes — and the patch beside it is the support; the
          collapse stays for the gates whose artifact is something to listen to or look at. */}
      {/* Not drawn at all when the message is already up in the artifacts section
          (`messageUpTop`): a casting gate with the report in two places would make the reader
          wonder which one is the real ask. */}
      {!messageUpTop && (
        <details className="gate-message" open={view.artifacts.length === 0 || view.stepId === "canon-gate"}>
          <summary>the gate's message{messageSummary === "" ? "" : ` — ${messageSummary}`}</summary>
          <div className="gate-message-scroll">
            <Markdown text={view.message} className="pane pane-tall" />
          </div>
        </details>
      )}
    </div>
  );
}
