# Casting gate legibility — design

**Date:** 2026-12-18. **Asked by:** Ryan, at the s02e04 casting gate: "What am I
supposed to be doing here? I see nothing to review. What is the point of this
gate?"

## Intent

The casting gate asks the showrunner to confirm voice assignments before the
render spends ElevenLabs credits, but the page hides both pieces of review
material it has:

1. **The production editor's gate report** (cast table, guest flags, heteronym
   decisions — 4,729 characters at s02e04) is the gate's rendered message, and
   the Gate page puts the message last, collapsed behind an expander whose
   summary shows only its first line. The 2026-10-15 ruling that put it there
   was made at a script gate, where the message is log-like text and the
   artifact (the script) is the thing to read. At the casting gate the
   relationship inverts: the artifact (`tts-script.json`) is reference and
   opens collapsed (the 2026-10-30 ruling), and the message IS the review
   material. `canon-gate` already has an exception on the same reasoning
   ("there the message *is* the content").
2. **The manifest check's warnings** (`validate-manifest`'s `WARN` stdout
   lines — 52 at s02e04, each one "worth a glance" by the validator's own
   comment) exist only as `script_line` events in the run log. No console
   surface shows them; the gate's message names only their count.

## The change (console only; no engine change)

1. **At `casting-gate`, the gate's message renders in full inside "what the
   gate is about"**, as markdown, after the purpose line and before the
   artifact list. The bottom "the gate's message" expander is not rendered at
   `casting-gate` — the message is already on the page, and a duplicate
   expander would be a second copy one click away. Every other gate keeps the
   2026-10-15 order unchanged (`canon-gate` keeps its open bottom expander;
   the script gates keep theirs collapsed).
2. **`GateView` gains `warnings: string[]`** (always present, empty when there
   are none). The server fills it from a table keyed on the gate's step id —
   `casting-gate` → `validate-manifest` — by collecting the `script_line`
   events of that step **since its most recent `step_started`** (the existing
   `sinceLastStart` scan in `console/server/runs.ts`, exported), keeping lines
   that start with `WARN ` on either stream, and stripping that prefix. The
   latest-window rule is what keeps a rejected-and-rebuilt manifest's old
   warnings from leaking into the new attempt. Gates with no table row get
   `[]`.
3. **The Gate page renders a warnings section** between the artifacts and
   "what the reviewers found", only when `warnings` is non-empty: heading
   `what the manifest check flagged`, then one line per warning in a
   scrollable mono pane. Plain register throughout; no new copy beyond the
   heading.

## Non-goals

- No engine or template change: the message and the WARN lines already carry
  everything; this is display.
- No change to any other gate's layout or to `gateSummaryLine`.
- No parsing of the report into structured data — it is markdown and renders
  as such.

## Approaches considered

- **Open the bottom expander at casting-gate** (one-line change): the report
  would still sit below the answer and the go-back; the top of the page would
  still read as "nothing to review". Rejected as not answering the complaint.
- **Structured cast table built server-side from the manifest**: duplicates
  what the editor's report already says, and a second renderer drifts.
  Rejected (YAGNI).
- **Chosen:** move the message into the artifacts section for this one gate
  and surface the WARN lines, both table-driven so a future gate (the final
  gate's publish-kit check, say) is one row each.
