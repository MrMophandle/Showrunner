import { Link } from "react-router-dom";
import { showHref, showPath, useApi, useConsole, useShowKey } from "../api.js";

/** The casting landing view: only the list of who still needs a voice. Each character links to
 *  their own screen (`CastingCharacter.tsx`), where the whole audition-and-cast flow happens one
 *  character at a time — the guided reflow of spec 2026-12-18, replacing the single screen that
 *  held every character's picks at once. Below the list, a "parked on references" section names
 *  the runs the Board's references line sends here, so the loop back to the run closes on this
 *  page. */

interface Need { slug: string; name: string; episodeId: string; tags: string[] }

export function Casting() {
  const showKey = useShowKey();
  const { show, rows } = useConsole();
  const episodesDir = show?.episodesDir ?? "Episodes";
  const needs = useApi<{ needs: Need[] }>(showPath(showKey, "/casting"));
  const list = needs.data?.needs ?? [];
  // Casting clears the voice-kind lines (they are in the needs list above), but a missing voice
  // file only the operator can put back, so only file-kind lines are listed here. A `refs-ready`
  // failure with every line clear needs nothing but the run resumed.
  const parked = (rows ?? []).filter((r) => r.failed?.stepId === "refs-ready" || r.needs.refsMissing.some((m) => m.kind === "file"));

  return (
    <div className="casting">
      <h1>casting</h1>
      <section className="casting-needs">
        <h2>who needs a voice</h2>
        {needs.data === null && needs.loading && <p className="quiet">reading the cast…</p>}
        {needs.error !== null && <p className="error-line">{needs.error}</p>}
        {needs.data !== null && list.length === 0 && (
          <p className="quiet">casting is clear: every speaking character has a filed voice. <Link to={showHref(showKey)}>back to the board</Link></p>
        )}
        <ul className="plain-list">
          {list.map((n) => (
            <li key={n.slug} className="casting-need">
              <Link to={n.slug}><strong>{n.name}</strong></Link>{" "}
              <span className="mono quiet">{n.episodeId}</span>{" "}
              {n.tags.map((t) => <span className="chip" key={t}>{t}</span>)}{" "}
              <a href={showPath(showKey, `/episodes/${encodeURIComponent(n.episodeId)}/files/${encodeURIComponent(episodesDir)}/${encodeURIComponent(n.episodeId)}/script.md`)} target="_blank" rel="noopener">script</a>
            </li>
          ))}
        </ul>
      </section>
      {parked.length > 0 && (
        <section className="casting-parked">
          <h2>parked on references</h2>
          <ul className="plain-list">
            {parked.map((r) => {
              const files = r.needs.refsMissing.filter((m) => m.kind === "file");
              return (
                <li key={r.id}>
                  <span className="mono">{r.id}</span>
                  {r.needs.refsMissing.length === 0 && <p className="quiet">every reference is in place — open the run and resume it.</p>}
                  {files.length > 0 && <ul className="plain-list">{files.map((m) => <li key={m.line} className="quiet">{m.line}</li>)}</ul>}
                  {r.runId !== undefined && <Link to={showHref(showKey, `/episodes/${r.id}/runs/${r.runId}`)}>open the run</Link>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
