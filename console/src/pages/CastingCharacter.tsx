import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { post, showPath, useApi, useConsole, useShowKey } from "../api.js";
import { readOnlyLine } from "../projections.js";

/** One character's casting screen — the guided flow (spec 2026-12-18, reflowed per the UX review
 *  of the same date): the page reads in the order the flow consumes its inputs. First what the
 *  audition needs (the lines, then the library search), then what the cast needs (the delivery
 *  direction, directly above the voice rows whose cast buttons it gates). Every row is one state
 *  machine over the server's job records; the screen polls the takes route while a job is live
 *  and stops when idle. The audition and cast buttons each spawn one billed `audition.py` job on
 *  the server — a failed job waits for a fresh click, never an automatic retry. */

interface Need { slug: string; name: string; episodeId: string; tags: string[] }
interface Candidate {
  voice_id: string; public_owner_id: string | null; name: string | null; description: string | null;
  labels: Record<string, unknown> | null; preview_url: string | null;
}
interface Take { file: string; voice_id: string | null }
interface Job { kind: "render" | "file"; state: "queued" | "running" | "done" | "failed"; voice_id: string; error?: string }
interface Panel {
  takes: Take[]; log: unknown; shortlist: { voices?: Candidate[] } | null;
  jobs: Job[]; lines: { source: "script" | "pasted" | "none"; lines: string[] };
  /** True only when the cast index holds a voiceReady seat reachable from the slug. */
  filed: boolean;
}

function labelText(labels: Candidate["labels"]): string {
  if (labels === null) return "";
  return Object.entries(labels).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k}: ${String(v)}`).join(" · ");
}

function savedVoices(shortlist: Panel["shortlist"]): Candidate[] {
  const v = shortlist?.voices;
  return Array.isArray(v) ? v.filter((x) => typeof x === "object" && x !== null && typeof x.voice_id === "string") : [];
}

type RowState =
  | { kind: "idle" }
  | { kind: "queued" }
  | { kind: "running" }
  | { kind: "failed"; error: string }
  | { kind: "ready"; takes: Take[]; castError?: string };

function rowState(voiceId: string, jobs: Job[], takes: Take[]): RowState {
  const own = takes.filter((t) => t.voice_id === voiceId);
  if (own.length > 0) {
    const file = jobs.find((j) => j.kind === "file" && j.voice_id === voiceId);
    return { kind: "ready", takes: own, ...(file?.state === "failed" ? { castError: file.error ?? "the cast failed" } : {}) };
  }
  const render = jobs.find((j) => j.kind === "render" && j.voice_id === voiceId);
  if (render?.state === "queued") return { kind: "queued" };
  if (render?.state === "running") return { kind: "running" };
  if (render?.state === "failed") return { kind: "failed", error: render.error ?? "the render failed" };
  return { kind: "idle" };
}

export function CastingCharacter() {
  const showKey = useShowKey();
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const { show, canAct, readOnly } = useConsole();
  const episodesDir = show?.episodesDir ?? "Episodes";
  const needs = useApi<{ needs: Need[] }>(showPath(showKey, "/casting"));
  const panel = useApi<Panel>(showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes`));

  // The direction draft survives a reload: it lives in the visible box and files nothing by
  // itself. Removed when a cast lands, since the seat carries the direction from then on.
  const draftKey = `casting-direction:${showKey}:${slug}`;
  const [direction, setDirectionState] = useState(() => localStorage.getItem(draftKey) ?? "");
  const setDirection = (v: string): void => {
    setDirectionState(v);
    try { localStorage.setItem(draftKey, v); } catch { /* a full store only loses the draft */ }
  };
  const [pasted, setPasted] = useState("");
  const [prefilled, setPrefilled] = useState(false);
  const [q, setQ] = useState("");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [accent, setAccent] = useState("");
  const [voices, setVoices] = useState<Candidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actError, setActError] = useState<{ voiceId: string | null; message: string } | null>(null);
  const [castingVoice, setCastingVoice] = useState<string | null>(null);

  const need = needs.data?.needs.find((n) => n.slug === slug) ?? null;
  // A slug missing from the needs list is either filed or a bad address; only the server's
  // `filed` tells them apart, so neither is claimed before the takes panel lands.
  const notAwaiting = needs.data !== null && need === null;
  const alreadyCast = notAwaiting && panel.data?.filed === true;
  const jobs = panel.data?.jobs ?? [];
  const takes = panel.data?.takes ?? [];
  const lines = panel.data?.lines ?? { source: "none" as const, lines: [] };
  const linesNeeded = panel.data !== null && lines.source !== "script";
  const jobsLive = jobs.some((j) => j.state === "queued" || j.state === "running");
  const fileLive = jobs.some((j) => j.kind === "file" && (j.state === "queued" || j.state === "running"));

  // Lines pasted before a reload come back from the server; fill the box with them once, when the
  // panel first loads, so the operator is not asked to re-paste what the auditions already read.
  useEffect(() => {
    if (prefilled || panel.data === null) return;
    setPrefilled(true);
    if (lines.source === "pasted" && pasted === "") setPasted(lines.lines.join("\n"));
  }, [prefilled, panel.data, lines, pasted]);

  // Poll while a job is live, so "rendering…" becomes takes without a reload; idle screens are
  // silent. `refetch` is a stable callback (api.ts).
  const refetchPanel = panel.refetch;
  const refetchNeeds = needs.refetch;
  useEffect(() => {
    if (!jobsLive) return;
    const t = setInterval(() => { refetchPanel(); }, 2500);
    return () => { clearInterval(t); };
  }, [jobsLive, refetchPanel]);

  // Only a cast started in this mount steers the screen: a done file job refreshes the needs
  // list, a failed one frees the button, and navigation waits for the needs refetch to drop the
  // slug — so a stale done record from an earlier cast steers nothing.
  const castJobState = castingVoice === null ? null
    : jobs.find((j) => j.kind === "file" && j.voice_id === castingVoice)?.state ?? null;
  useEffect(() => {
    if (castJobState === "done") {
      refetchNeeds();
      try { localStorage.removeItem(draftKey); } catch { /* nothing to lose */ }
    }
    if (castJobState === "failed") setCastingVoice(null);
  }, [castJobState, refetchNeeds, draftKey]);
  useEffect(() => {
    if (castingVoice !== null && needs.data !== null && !needs.data.needs.some((n) => n.slug === slug)) {
      navigate("..", { relative: "path" });
    }
  }, [castingVoice, needs.data, slug, navigate]);
  // A reload during the cast skips the removal above; the filed screen is the backstop, so a
  // reopened seat months later cannot prefill a stale direction. A failed cast keeps the draft.
  useEffect(() => {
    if (alreadyCast) { try { localStorage.removeItem(draftKey); } catch { /* nothing to lose */ } }
  }, [alreadyCast, draftKey]);

  async function search(): Promise<void> {
    setSearching(true);
    setSearchError(null);
    const params = new URLSearchParams();
    for (const [k, v] of [["q", q], ["gender", gender], ["age", age], ["accent", accent]] as const) {
      if (v.trim() !== "") params.set(k, v.trim());
    }
    try {
      const res = await fetch(showPath(showKey, `/casting/search?${params.toString()}`));
      const text = await res.text();
      const body = (text === "" ? {} : JSON.parse(text)) as { voices?: Candidate[]; error?: string };
      if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
      setVoices(body.voices ?? []);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  }

  // A refused click explains itself on the row that was clicked; the page-top slot is only for
  // errors with no row.
  async function act(voiceId: string | null, run: () => Promise<unknown>): Promise<void> {
    setActError(null);
    try { await run(); } catch (err) {
      setActError({ voiceId, message: err instanceof Error ? err.message : String(err) });
      setCastingVoice(null);
    }
    refetchPanel();
  }

  const audition = (voice: Candidate) => act(voice.voice_id, () => post(
    showPath(showKey, `/casting/${encodeURIComponent(slug)}/auditions`),
    linesNeeded ? { voice, lines: pasted } : { voice },
  ));
  const cast = (voiceId: string) => {
    setCastingVoice(voiceId);
    return act(voiceId, () => post(showPath(showKey, `/casting/${encodeURIComponent(slug)}/cast`), { voice_id: voiceId, direction }));
  };

  // One row per voice — everything auditioned before (the saved shortlist), new search results,
  // and any job or take whose voice the shortlist lost — deduped, then grouped: money has been
  // spent on "auditioned voices"; "search results" are fresh candidates.
  const rows = new Map<string, Candidate>();
  for (const v of savedVoices(panel.data?.shortlist ?? null)) rows.set(v.voice_id, v);
  for (const v of voices ?? []) if (!rows.has(v.voice_id)) rows.set(v.voice_id, v);
  for (const id of [...jobs.map((j) => j.voice_id), ...takes.map((t) => t.voice_id)]) {
    if (id !== null && !rows.has(id)) {
      rows.set(id, { voice_id: id, public_owner_id: null, name: null, description: null, labels: null, preview_url: null });
    }
  }
  const auditionedIds = new Set<string>(savedVoices(panel.data?.shortlist ?? null).map((v) => v.voice_id));
  for (const j of jobs) auditionedIds.add(j.voice_id);
  for (const t of takes) if (t.voice_id !== null) auditionedIds.add(t.voice_id);
  const auditioned = [...rows.values()].filter((v) => auditionedIds.has(v.voice_id));
  const searchRows = [...rows.values()].filter((v) => !auditionedIds.has(v.voice_id));

  const title = need?.name ?? slug;
  const auditionReady = canAct && !alreadyCast && !fileLive && castingVoice === null && !(linesNeeded && pasted.trim() === "");

  // Until the needs list lands, the slug is unconfirmed: show only the shell, so no billed
  // audition button is offered on an address that may not be awaiting a voice.
  if (needs.data === null) {
    return (
      <div className="casting">
        <p><Link to=".." relative="path" className="link-plain">◂ casting</Link></p>
        <h1>{title}</h1>
        {needs.error !== null && <p className="error-line">{needs.error}</p>}
        {panel.error !== null && <p className="error-line">{panel.error}</p>}
      </div>
    );
  }

  if (notAwaiting) {
    return (
      <div className="casting">
        <p><Link to=".." relative="path" className="link-plain">◂ casting</Link></p>
        <h1>{title}</h1>
        {panel.error !== null && <p className="error-line">{panel.error}</p>}
        {panel.data !== null && (panel.data.filed
          ? <p className="quiet">this character has a filed voice.</p>
          : <p className="quiet">no character by this name is awaiting a voice — check the address against the casting list.</p>)}
      </div>
    );
  }

  const renderRow = (v: Candidate) => {
    const state = rowState(v.voice_id, jobs, takes);
    return (
      <li key={v.voice_id} className="casting-candidate">
        <strong>{v.name ?? v.voice_id}</strong>{" "}
        <span className="quiet">{labelText(v.labels)}</span>
        {v.description !== null && <p>{v.description}</p>}
        {v.preview_url !== null && (
          <div>
            <div className="quiet">library preview</div>
            <audio controls preload="none" src={v.preview_url} />
          </div>
        )}
        {state.kind === "idle" && canAct && (
          <div>
            <button type="button" className="btn btn-small" disabled={!auditionReady} onClick={() => { void audition(v); }}>
              audition this voice
            </button>
            {linesNeeded && pasted.trim() === "" && <span className="quiet"> paste the audition lines above first</span>}
          </div>
        )}
        {state.kind === "queued" && <p className="quiet">waiting to render</p>}
        {state.kind === "running" && <p className="quiet">rendering…</p>}
        {state.kind === "failed" && (
          <div>
            <p className="error-line">{state.error}</p>
            {canAct && (
              <button type="button" className="btn btn-small" disabled={!auditionReady} onClick={() => { void audition(v); }}>
                audition again
              </button>
            )}
          </div>
        )}
        {state.kind === "ready" && (
          <div className="casting-takes">
            {state.castError !== undefined && <p className="error-line">{state.castError}</p>}
            <div className="quiet">takes in this voice</div>
            {state.takes.map((t) => (
              <div key={t.file}>
                <div className="mono quiet">{t.file}</div>
                <audio controls preload="none" src={showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes/${encodeURIComponent(t.file)}`)} />
              </div>
            ))}
            <p className="quiet">casting locks this voice in and deletes the other auditioned voices.</p>
            {canAct && (
              <>
                <button
                  type="button" className="btn btn-primary"
                  disabled={direction.trim() === "" || castingVoice !== null}
                  onClick={() => { void cast(v.voice_id); }}
                >
                  {castingVoice === v.voice_id ? "casting…" : `Cast as ${title}`}
                </button>
                {direction.trim() === "" && <span className="quiet"> write the delivery direction above first</span>}
              </>
            )}
          </div>
        )}
        {actError !== null && actError.voiceId === v.voice_id && <p className="error-line">{actError.message}</p>}
      </li>
    );
  };

  return (
    <div className="casting">
      <p><Link to=".." relative="path" className="link-plain">◂ casting</Link></p>
      <h1>{title}</h1>
      {readOnly && <p className="action-reason">{readOnlyLine(showKey, "no audition or cast is started here")}</p>}
      {need !== null && (
        <p>
          {need.tags.map((t) => <span className="chip" key={t}>{t}</span>)}{" "}
          <span className="mono quiet">{need.episodeId}</span>{" "}
          <a href={showPath(showKey, `/episodes/${encodeURIComponent(need.episodeId)}/files/${encodeURIComponent(episodesDir)}/${encodeURIComponent(need.episodeId)}/script.md`)} target="_blank" rel="noopener">script</a>
        </p>
      )}
      {needs.error !== null && <p className="error-line">{needs.error}</p>}
      {panel.error !== null && <p className="error-line">{panel.error}</p>}
      {actError !== null && actError.voiceId === null && <p className="error-line">{actError.message}</p>}

      {panel.data !== null && lines.source === "script" && (
        <section className="casting-lines">
          <h3>auditions render these script lines</h3>
          <ul className="plain-list quiet">{lines.lines.map((l, i) => <li key={`${i}-${l}`}>{l}</li>)}</ul>
        </section>
      )}
      {linesNeeded && (
        <section className="casting-lines">
          <h3>audition lines</h3>
          <p className="quiet">the script never names this character's lines; paste the lines to audition</p>
          <textarea className="auto-textarea" aria-label="audition lines" value={pasted} onChange={(e) => { setPasted(e.target.value); }} />
          {lines.source === "pasted" && (
            <p className="quiet">auditions already rendered read the lines pasted at the time; changing the lines changes only new auditions.</p>
          )}
        </section>
      )}

      <section className="casting-search">
        <h2>search the voice library</h2>
        <form onSubmit={(e) => { e.preventDefault(); void search(); }}>
          <input type="text" aria-label="search" placeholder="search" value={q} onChange={(e) => { setQ(e.target.value); }} />{" "}
          <select aria-label="gender" value={gender} onChange={(e) => { setGender(e.target.value); }}>
            <option value="">any gender</option>
            <option value="male">male</option>
            <option value="female">female</option>
            <option value="neutral">neutral</option>
          </select>{" "}
          <select aria-label="age" value={age} onChange={(e) => { setAge(e.target.value); }}>
            <option value="">any age</option>
            <option value="young">young</option>
            <option value="middle_aged">middle aged</option>
            <option value="old">old</option>
          </select>{" "}
          <input type="text" aria-label="accent" placeholder="accent" value={accent} onChange={(e) => { setAccent(e.target.value); }} />{" "}
          <button type="submit" className="btn" disabled={searching}>{searching ? "searching…" : "search"}</button>
        </form>
        {searchError !== null && <p className="error-line">{searchError}</p>}
        {voices !== null && voices.length === 0 && <p className="quiet">the library returned no voices for that search.</p>}
        {voices !== null && voices.length === 1 && <p className="quiet">the library returned one voice; it is listed below.</p>}
        {voices !== null && voices.length > 1 && <p className="quiet">the library returned {voices.length} voices; they are listed below.</p>}
      </section>

      <section className="casting-direction">
        <h2>delivery direction</h2>
        <p className="quiet">how the lines should be read — required to cast</p>
        <textarea className="auto-textarea" aria-label="delivery direction" value={direction} onChange={(e) => { setDirection(e.target.value); }} />
      </section>

      <section className="casting-voices">
        {(auditioned.length > 0 || searchRows.length > 0) && (
          <p className="quiet">each audition is one billed ElevenLabs render; casting bills one more, the calibration take. nothing retries itself — a failed job waits for your click.</p>
        )}
        {fileLive && <p className="quiet">casting is underway; auditions wait until it finishes.</p>}
        {auditioned.length > 0 && (
          <>
            <h3>auditioned voices</h3>
            <ul className="plain-list">{auditioned.map(renderRow)}</ul>
          </>
        )}
        {searchRows.length > 0 && (
          <>
            <h3>search results</h3>
            <ul className="plain-list">{searchRows.map(renderRow)}</ul>
          </>
        )}
      </section>
    </div>
  );
}
