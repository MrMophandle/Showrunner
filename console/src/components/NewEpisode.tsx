import { useEffect, useState } from "react";
import { post, showPath } from "../api.js";
import type { SlateRow } from "../../shared/types.js";

/** The New episode form: an id and a premise, which is the whole of what an episode is before a
 *  run has touched it.
 *
 *  It writes one file — `<episodesDir>/<id>/premise.md` — and the server writes it with the `wx`
 *  flag, so two operators creating the same episode cannot both believe they did. An id that
 *  already has a premise is refused with the server's own message ("edit the premise rather than
 *  creating the episode again"), and that refusal is shown as it came: this form is deliberately
 *  not an editor. Editing an existing premise is a file on a disk the operator has, and a console
 *  that offered to overwrite it would be the one thing in this program that could lose the
 *  showrunner's own writing.
 *
 *  `showKey` is a prop rather than a `useShowKey()` call of its own because the Board already
 *  holds the key it rendered this form for: one source, and the form cannot post an episode into a
 *  show the Board is not showing. The Board renders no form at all for a read-only show, so this
 *  component never has to think about a POST that would be refused.
 *
 *  `slate` offers the season plan's unproduced rows as starting points (spec 2026-12-15). Picking
 *  a row copies its concept into the premise as a snapshot — the operator's edits after that are
 *  what post, and the slate is never consulted again. `preselect` is the Board's create affordance
 *  reaching in: when it changes to a row's id, the form opens already prefilled on that row. */
export function NewEpisode({ showKey, episodesDir, onCreated, slate, preselect, onClose }: {
  showKey: string;
  episodesDir: string;
  onCreated: (id: string) => void;
  slate?: SlateRow[];
  preselect?: string | null;
  /** Called when the operator closes the `<details>`. The Board uses it to reset `preselect` to
   *  null, so the same strip row's create button works again after a close (final review
   *  2026-12-15, Important 3: an unchanged `preselect` value fires no effect). */
  onClose?: () => void;
}) {
  const [id, setId] = useState("");
  const [premise, setPremise] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState(false);

  const rows = slate ?? [];

  function pick(rowId: string): void {
    setPicked(rowId);
    const row = rows.find((r) => r.id === rowId);
    if (row === undefined) return; // the blank option: clears nothing the operator has typed
    setId(row.id);
    setPremise(row.concept);
  }

  useEffect(() => {
    if (preselect === undefined || preselect === null || preselect === "") return;
    pick(preselect);
    setOpen(true);
    // `rows` is deliberately not a dependency: the preselect applies when the Board's create
    // affordance changes it, not when a slate refetch re-delivers the same rows.
  }, [preselect]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickedRow = rows.find((r) => r.id === picked);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await post(showPath(showKey, "/episodes"), { id: id.trim(), premise });
      setNotice(`${episodesDir}/${id.trim()}/premise.md written`);
      onCreated(id.trim());
      setId("");
      setPremise("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="new-episode"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) onClose?.();
      }}
    >
      <summary>new episode</summary>
      <form
        className="new-episode-form"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        {rows.length > 0 && (
          <>
            <label htmlFor="new-from-slate">from the slate</label>
            <select
              id="new-from-slate"
              value={picked}
              onChange={(e) => { pick(e.target.value); }}
            >
              <option value=""></option>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.id} — "{row.title}" — {row.status}
                </option>
              ))}
            </select>
            {pickedRow !== undefined && pickedRow.status === "DRAFT" && (
              <p className="notice-line">
                This row is still DRAFT in the season plan — pending an episode-by-episode walkthrough.
              </p>
            )}
          </>
        )}
        <label htmlFor="new-id">id</label>
        <input
          id="new-id"
          className="mono"
          type="text"
          placeholder="s02e04"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={id}
          onChange={(e) => { setId(e.target.value); }}
        />
        <label htmlFor="new-premise">premise</label>
        <textarea
          id="new-premise"
          rows={4}
          placeholder="what the episode is about — the one paragraph the outline is written from"
          value={premise}
          onChange={(e) => { setPremise(e.target.value); }}
        />
        <div className="action-row">
          <button type="submit" className="btn btn-primary" disabled={busy || id.trim() === "" || premise.trim() === ""}>
            {busy ? "creating…" : "create the episode"}
          </button>
          <span className="action-reason">writes {episodesDir}/{id.trim() === "" ? "<id>" : id.trim()}/premise.md and nothing else</span>
        </div>
        {notice !== null && <p className="notice-line">{notice}</p>}
        {error !== null && <p className="error-line">{error}</p>}
      </form>
    </details>
  );
}
