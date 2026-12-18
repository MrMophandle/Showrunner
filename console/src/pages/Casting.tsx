import { Link } from "react-router-dom";
import { showPath, useApi, useConsole, useShowKey } from "../api.js";

/** The casting landing view: only the list of who still needs a voice. Each character links to
 *  their own screen (`CastingCharacter.tsx`), where the whole audition-and-cast flow happens one
 *  character at a time — the guided reflow of spec 2026-12-18, replacing the single screen that
 *  held every character's picks at once. */

interface Need { slug: string; name: string; episodeId: string; tags: string[] }

export function Casting() {
  const showKey = useShowKey();
  const { show } = useConsole();
  const episodesDir = show?.episodesDir ?? "Episodes";
  const needs = useApi<{ needs: Need[] }>(showPath(showKey, "/casting"));
  const list = needs.data?.needs ?? [];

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
              <Link to={n.slug}><strong>{n.name}</strong></Link>{" "}
              <span className="mono quiet">{n.episodeId}</span>{" "}
              {n.tags.map((t) => <span className="chip" key={t}>{t}</span>)}{" "}
              <a href={showPath(showKey, `/episodes/${encodeURIComponent(n.episodeId)}/files/${encodeURIComponent(episodesDir)}/${encodeURIComponent(n.episodeId)}/script.md`)}>script</a>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
