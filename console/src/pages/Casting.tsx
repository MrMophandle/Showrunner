import { useCallback, useEffect, useRef, useState } from "react";
import { post, showPath, useApi, useConsole, useShowKey } from "../api.js";

/** The Casting page: who still needs a voice, a search of the ElevenLabs shared-voice library with
 *  a preview player per candidate, and one character's shortlist and audition takes.
 *
 *  **Read-mostly.** The only write is the shortlist POST, which saves the candidates the operator
 *  ticked as `Production/casting/<slug>/shortlist.json` for `scripts/audition.py render` to read.
 *  Rendering the takes and filing the chosen voice stay in the terminal.
 *
 *  **Previews are direct.** A candidate's `preview_url` is a public CDN MP3 and goes straight into
 *  an `<audio src>`; the console server never proxies it. A candidate with no preview renders
 *  without a player. The server answers 503 `{error}` when it holds no ElevenLabs key and 502
 *  `{error}` when the library failed; this page prints those strings as they arrive. */

interface Need { slug: string; name: string; episodeId: string; tags: string[] }
interface Candidate {
  voice_id: string; public_owner_id: string | null; name: string | null; description: string | null;
  labels: Record<string, unknown> | null; preview_url: string | null;
}
interface Take { file: string; voice_id: string | null }

function labelText(labels: Candidate["labels"]): string {
  if (labels === null) return "";
  return Object.entries(labels).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k}: ${String(v)}`).join(" · ");
}

interface Saved { written_at?: string; voices?: Candidate[] }

function savedVoices(shortlist: Saved | null | undefined): Candidate[] {
  const v = shortlist?.voices;
  return Array.isArray(v) ? v.filter((x) => typeof x === "object" && x !== null && typeof x.voice_id === "string") : [];
}

/** One character's shortlist and takes. Rendered with `key={slug}`, so a switch of character mounts
 *  a fresh panel and its fetch: `useApi` keeps the previous path's data until the new one lands,
 *  and a keyed mount means that previous data is never another character's. The first load of the
 *  saved shortlist seeds the selection through `onSeed`, which the parent honours only when the
 *  operator has not ticked anything for this slug yet. */
function CharacterPanel({ showKey, need, picked, canAct, onSeed }: {
  showKey: string; need: Need; picked: Candidate[]; canAct: boolean;
  onSeed: (slug: string, voices: Candidate[]) => void;
}) {
  const slug = need.slug;
  const takes = useApi<{ takes: Take[]; shortlist: Saved | null }>(showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes`));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const loaded = takes.data;
  useEffect(() => {
    if (loaded !== null) onSeed(slug, savedVoices(loaded.shortlist));
  }, [loaded, slug, onSeed]);

  async function save(): Promise<void> {
    setSaving(true);
    setSaveError(null);
    try {
      await post(showPath(showKey, `/casting/${encodeURIComponent(slug)}/shortlist`), { voices: picked });
      takes.refetch();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const saved = savedVoices(loaded?.shortlist);
  return (
    <section className="casting-shortlist">
      <h2>{need.name}: shortlist and takes</h2>
      {takes.error !== null && <p className="error-line">{takes.error}</p>}
      <h3>saved shortlist</h3>
      {saved.length === 0
        ? <p className="quiet">nothing saved for this character yet.</p>
        : <ul className="plain-list">{saved.map((p) => <li key={p.voice_id}>{p.name ?? p.voice_id} <span className="mono quiet">{p.voice_id}</span></li>)}</ul>}
      {loaded?.shortlist?.written_at !== undefined && <p className="quiet">saved {loaded.shortlist.written_at}</p>}
      <h3>selected to save</h3>
      {picked.length === 0
        ? <p className="quiet">no candidates ticked; add some from the search results.</p>
        : <ul className="plain-list">{picked.map((p) => <li key={p.voice_id}>{p.name ?? p.voice_id} <span className="mono quiet">{p.voice_id}</span></li>)}</ul>}
      <button type="button" className="btn btn-primary" disabled={saving || picked.length === 0 || !canAct} onClick={() => { void save(); }}>
        {saving ? "saving…" : "Save Shortlist"}
      </button>
      {saveError !== null && <p className="error-line">{saveError}</p>}
      <div className="casting-takes">
        <h3>rendered takes</h3>
        {loaded !== null && loaded.takes.length === 0 && (
          <p className="quiet">no takes rendered for this character yet; render them from the saved shortlist with scripts/audition.py render</p>
        )}
        <ul className="plain-list">
          {(loaded?.takes ?? []).map((t) => (
            <li key={t.file}>
              <div className="mono">{t.file}{t.voice_id !== null ? ` (voice ${t.voice_id})` : ""}</div>
              <audio controls preload="none" src={showPath(showKey, `/casting/${encodeURIComponent(slug)}/takes/${encodeURIComponent(t.file)}`)} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Casting() {
  const showKey = useShowKey();
  const { show, canAct } = useConsole();
  const episodesDir = show?.episodesDir ?? "Episodes";
  const needs = useApi<{ needs: Need[] }>(showPath(showKey, "/casting"));
  const [slug, setSlug] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [accent, setAccent] = useState("");
  const [voices, setVoices] = useState<Candidate[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [picks, setPicks] = useState<Record<string, Candidate[]>>({});

  const list = needs.data?.needs ?? [];
  const current = list.find((n) => n.slug === slug) ?? null;

  const picked = slug === null ? [] : picks[slug] ?? [];
  // Seed once per slug. The first seed unions the saved rows with any rows the operator already
  // ticked (deduped by voice_id), so a fetch landing late neither drops the saved shortlist nor
  // lets Save overwrite it with only the ticked rows; later seeds are ignored, so a row the
  // operator unticked after the first seed is never re-added.
  const seeded = useRef<Set<string>>(new Set());
  const seed = useCallback((forSlug: string, voices: Candidate[]): void => {
    if (seeded.current.has(forSlug)) return;
    seeded.current.add(forSlug);
    setPicks((cur) => {
      const ticked = cur[forSlug] ?? [];
      const have = new Set(ticked.map((v) => v.voice_id));
      return { ...cur, [forSlug]: [...ticked, ...voices.filter((v) => !have.has(v.voice_id))] };
    });
  }, []);

  function choose(next: string): void {
    if (next === slug) return;
    setSlug(next);
  }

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

  function toggle(voice: Candidate): void {
    if (slug === null) return;
    setPicks((cur) => {
      const now = cur[slug] ?? [];
      return { ...cur, [slug]: now.some((v) => v.voice_id === voice.voice_id) ? now.filter((v) => v.voice_id !== voice.voice_id) : [...now, voice] };
    });
  }

  return (
    <main className="casting">
      <h1>casting</h1>

      <section className="casting-needs">
        <h2>who needs a voice</h2>
        {needs.error !== null && <p className="error-line">{needs.error}</p>}
        {needs.data !== null && list.length === 0 && <p className="quiet">casting is clear: every speaking character has a filed voice.</p>}
        <ul className="plain-list">
          {list.map((n) => (
            <li key={n.slug} className="casting-need">
              <strong>{n.name}</strong>{" "}
              <span className="mono quiet">{n.episodeId}</span>{" "}
              {n.tags.map((t) => <span className="chip" key={t}>{t}</span>)}{" "}
              <a href={showPath(showKey, `/episodes/${encodeURIComponent(n.episodeId)}/files/${encodeURIComponent(episodesDir)}/${encodeURIComponent(n.episodeId)}/script.md`)}>script</a>{" "}
              <button type="button" className="btn btn-small" aria-pressed={n.slug === slug} onClick={() => { choose(n.slug); }}>
                {n.slug === slug ? "selected" : "shortlist for this character"}
              </button>
            </li>
          ))}
        </ul>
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
        <ul className="plain-list">
          {(voices ?? []).map((v) => (
            <li key={v.voice_id} className="casting-candidate">
              <strong>{v.name ?? v.voice_id}</strong>{" "}
              <span className="quiet">{labelText(v.labels)}</span>
              {v.description !== null && <p>{v.description}</p>}
              {v.preview_url !== null && <audio controls preload="none" src={v.preview_url} />}
              <div>
                <button
                  type="button" className="btn btn-small" disabled={current === null || !canAct}
                  aria-pressed={picked.some((p) => p.voice_id === v.voice_id)} onClick={() => { toggle(v); }}
                >
                  {picked.some((p) => p.voice_id === v.voice_id) ? "on the shortlist" : "add to shortlist"}
                </button>
                {current === null && <span className="quiet"> choose a character above first</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {current !== null && (
        <CharacterPanel key={current.slug} showKey={showKey} need={current} picked={picked} canAct={canAct} onSeed={seed} />
      )}
    </main>
  );
}
