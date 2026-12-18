import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { post, showPath, useApi, useConsole, useShowKey } from "../api.js";

/** One character's casting screen — the guided flow (spec 2026-12-18): search the library, click a
 *  candidate to render their script lines in that voice immediately, preview the takes on the row,
 *  and cast the winner. Every row is one state machine over the server's job records; the screen
 *  polls the takes route while a job is live and stops when idle. The audition and cast buttons
 *  each spawn one billed `audition.py` job on the server — a failed job waits for a fresh click,
 *  never an automatic retry. */

interface Need { slug: string; name: string; episodeId: string; tags: string[] }
interface Candidate {
  voice_id: string; public_owner_id: string | null; name: string | null; description: string | null;
  labels: Record<string, unknown> | null; preview_url: string | null;
}
interface Take { file: string; voice_id: string | null }
interface Job { kind: "render" | "file"; state: "queued" | "running" | "done" | "failed"; voice_id: string; error?: string }
interface Panel {
  takes: Take[]; log: unknown; shortlist: { voices?: Candidate[] } | null;
  jobs: Job[]; lines: { source: "script" | "none"; lines: string[] };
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
  const { show, canAct } = useConsole();
  const episodesDir = show?.episodesDir ?? "Episodes";
  const needs = useApi<{ needs: Need[] }>(showPath(showKey, "/casting"));
  const panel = useApi<Panel>(showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes`));

  const [direction, setDirection] = useState("");
  const [pasted, setPasted] = useState("");
  const [q, setQ] = useState("");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [accent, setAccent] = useState("");
  const [voices, setVoices] = useState<Candidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const [castingVoice, setCastingVoice] = useState<string | null>(null);

  const need = needs.data?.needs.find((n) => n.slug === slug) ?? null;
  const alreadyCast = needs.data !== null && need === null;
  const jobs = panel.data?.jobs ?? [];
  const takes = panel.data?.takes ?? [];
  const lines = panel.data?.lines ?? { source: "none" as const, lines: [] };
  const linesNeeded = panel.data !== null && lines.source === "none";
  const jobsLive = jobs.some((j) => j.state === "queued" || j.state === "running");
  const fileLive = jobs.some((j) => j.kind === "file" && (j.state === "queued" || j.state === "running"));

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
    if (castJobState === "done") refetchNeeds();
    if (castJobState === "failed") setCastingVoice(null);
  }, [castJobState, refetchNeeds]);
  useEffect(() => {
    if (castingVoice !== null && needs.data !== null && !needs.data.needs.some((n) => n.slug === slug)) {
      navigate("..", { relative: "path" });
    }
  }, [castingVoice, needs.data, slug, navigate]);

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

  async function act(run: () => Promise<unknown>): Promise<void> {
    setActError(null);
    try { await run(); } catch (err) {
      setActError(err instanceof Error ? err.message : String(err));
      setCastingVoice(null);
    }
    refetchPanel();
  }

  const audition = (voice: Candidate) => act(() => post(
    showPath(showKey, `/casting/${encodeURIComponent(slug)}/auditions`),
    linesNeeded ? { voice, lines: pasted } : { voice },
  ));
  const cast = (voiceId: string) => {
    setCastingVoice(voiceId);
    return act(() => post(showPath(showKey, `/casting/${encodeURIComponent(slug)}/cast`), { voice_id: voiceId, direction }));
  };

  // One row per voice: everything auditioned before (the saved shortlist), then new search results,
  // then any job or take whose voice the shortlist lost — deduped, so a searched voice that is
  // already rendering shows its real state.
  const rows = new Map<string, Candidate>();
  for (const v of savedVoices(panel.data?.shortlist ?? null)) rows.set(v.voice_id, v);
  for (const v of voices ?? []) if (!rows.has(v.voice_id)) rows.set(v.voice_id, v);
  for (const id of [...jobs.map((j) => j.voice_id), ...takes.map((t) => t.voice_id)]) {
    if (id !== null && !rows.has(id)) {
      rows.set(id, { voice_id: id, public_owner_id: null, name: null, description: null, labels: null, preview_url: null });
    }
  }

  const title = need?.name ?? slug;
  const auditionReady = canAct && !alreadyCast && !fileLive && castingVoice === null && !(linesNeeded && pasted.trim() === "");

  if (alreadyCast) {
    return (
      <main className="casting">
        <p><Link to=".." relative="path" className="link-plain">◂ casting</Link></p>
        <h1>{title}</h1>
        <p className="quiet">this character has a filed voice.</p>
      </main>
    );
  }

  return (
    <main className="casting">
      <p><Link to=".." relative="path" className="link-plain">◂ casting</Link></p>
      <h1>{title}</h1>
      {need !== null && (
        <p>
          {need.tags.map((t) => <span className="chip" key={t}>{t}</span>)}{" "}
          <span className="mono quiet">{need.episodeId}</span>{" "}
          <a href={showPath(showKey, `/episodes/${encodeURIComponent(need.episodeId)}/files/${encodeURIComponent(episodesDir)}/${encodeURIComponent(need.episodeId)}/script.md`)}>script</a>
        </p>
      )}
      {needs.error !== null && <p className="error-line">{needs.error}</p>}
      {panel.error !== null && <p className="error-line">{panel.error}</p>}
      {actError !== null && <p className="error-line">{actError}</p>}

      {panel.data !== null && lines.source === "script" && (
        <section className="casting-lines">
          <h3>auditions render these script lines</h3>
          <ul className="plain-list quiet">{lines.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </section>
      )}
      {linesNeeded && (
        <section className="casting-lines">
          <h3>audition lines</h3>
          <p className="quiet">the script never names this character's lines; paste the lines to audition</p>
          <textarea aria-label="audition lines" value={pasted} onChange={(e) => { setPasted(e.target.value); }} />
        </section>
      )}

      <section className="casting-direction">
        <h3>delivery direction</h3>
        <p className="quiet">how the lines should be read — required to cast</p>
        <textarea aria-label="delivery direction" value={direction} onChange={(e) => { setDirection(e.target.value); }} />
      </section>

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
      </section>

      <section className="casting-voices">
        <ul className="plain-list">
          {[...rows.values()].map((v) => {
            const state = rowState(v.voice_id, jobs, takes);
            return (
              <li key={v.voice_id} className="casting-candidate">
                <strong>{v.name ?? v.voice_id}</strong>{" "}
                <span className="quiet">{labelText(v.labels)}</span>
                {v.description !== null && <p>{v.description}</p>}
                {v.preview_url !== null && <audio controls preload="none" src={v.preview_url} />}
                {state.kind === "idle" && (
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
                    <button type="button" className="btn btn-small" disabled={!auditionReady} onClick={() => { void audition(v); }}>
                      audition again
                    </button>
                  </div>
                )}
                {state.kind === "ready" && (
                  <div className="casting-takes">
                    {state.castError !== undefined && <p className="error-line">{state.castError}</p>}
                    {state.takes.map((t) => (
                      <div key={t.file}>
                        <div className="mono quiet">{t.file}</div>
                        <audio controls preload="none" src={showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes/${encodeURIComponent(t.file)}`)} />
                      </div>
                    ))}
                    <button
                      type="button" className="btn btn-primary"
                      disabled={!canAct || direction.trim() === "" || castingVoice !== null}
                      onClick={() => { void cast(v.voice_id); }}
                    >
                      {castingVoice === v.voice_id ? "casting…" : `Cast as ${title}`}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </main>
  );
}
