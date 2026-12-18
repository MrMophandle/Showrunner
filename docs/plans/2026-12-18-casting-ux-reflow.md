# Casting UX Reflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement every finding of the 2026-12-18 UX review of the guided casting flow — the page reads in the order the flow consumes its inputs, every disabled control names its gate, and pasted lines survive a reload.

**Architecture:** One server change (`auditionLines` reads `lines.txt` back as a third source) and one client reflow of `console/src/pages/CastingCharacter.tsx` (section reorder, row grouping, in-row errors, copy lines, localStorage direction draft). No route shapes change beyond the `lines.source` union gaining `"pasted"`.

**Tech Stack:** Existing console stack (Node/TS server, React client, vitest + testing-library).

**Spec:** docs/specs/2026-12-18-casting-ux-reflow-design.md (the UX review, approved by Ryan 2026-12-18 "build it, update as many of their findings as possible")

## Global Constraints

- No recommendation introduces auto-rendering, auto-retry, or any unclicked billed call; the delivery direction stays required server-side (`startCast` check untouched).
- Exact copy strings, verbatim:
  - "write the delivery direction above first"
  - "casting locks this voice in and deletes the other auditioned voices."
  - "casting is underway; auditions wait until it finishes."
  - "auditioned voices" / "search results" (group headings)
  - "library preview" / "takes in this voice" (player labels)
  - "the library returned one voice; it is listed below." / "the library returned N voices; they are listed below."
  - "auditions already rendered read the lines pasted at the time; changing the lines changes only new auditions."
- Page order after reflow: back link + header → audition lines panel → search (with result count) → delivery direction (h2, `auto-textarea`) → voice rows (grouped).
- Both casting textareas get `className="auto-textarea"`.
- The direction draft persists per character at localStorage key `casting-direction:<showKey>:<slug>`, restored on mount, removed when a cast files.
- Client tests clear localStorage between tests.

## Review Focus

- A reload mid-flow with pasted lines: the box must come back filled from the server and auditions must be enabled without re-pasting.
- A refused POST (409) must surface inside the clicked row, not at the page top.
- The localStorage draft must never cast by itself — it only fills the visible box.
- Group headings must not appear for empty groups.
- All pre-reflow behavior pinned by the existing 10 client tests must survive the reorder.

---

### Task 1: The server returns pasted lines as a source

**Files:**
- Modify: `console/server/casting.ts` (`auditionLines`, the `source` union)
- Test: `console/test/casting.test.ts`

**Interfaces:**
- Produces: `auditionLines` → `{ source: "script" | "pasted" | "none"; lines: string[] }`; when extraction finds nothing but `Production/casting/<slug>/jobs`-sibling `lines.txt` exists with non-blank content, `source: "pasted"` with its non-empty lines in file order.

- [ ] **Step 1: Write the failing test** — in the takes/lines describe block: write `Production/casting/fenn/lines.txt` with two lines for a show whose script never names Fenn; GET takes; expect `lines: { source: "pasted", lines: ["…", "…"] }`.
- [ ] **Step 2: Run it, watch it fail** (source comes back "none").
- [ ] **Step 3: Implement** — in `auditionLines`, on the empty-extraction path, read `lines.txt` from `castingDir(ctx, slug)`; non-blank → `{ source: "pasted", lines }`; missing/blank → `"none"` as today. Widen the union here and in the client `Panel` type.
- [ ] **Step 4: Tests pass; typecheck clean.**
- [ ] **Step 5: Commit.**

### Task 2: The client reflow — all nine findings

**Files:**
- Modify: `console/src/pages/CastingCharacter.tsx`
- Test: `console/test/client/casting-page.test.tsx`

**Interfaces:**
- Consumes: Task 1's `source: "pasted"`.

- [ ] **Step 1: Write the failing tests** (each watched red):
  - "pasted lines come back after a reload": panel serves `source: "pasted"` → textarea prefilled with the lines joined by newline; audition button enabled.
  - "the dimmed cast button names its gate": ready row, empty direction → "write the delivery direction above first" visible; typing a direction removes it.
  - "a refused audition shows its error on its row": POST rejects → the message renders inside that voice's `<li>`.
  - "the cast hint states the deletion": ready row → "casting locks this voice in and deletes the other auditioned voices." visible.
  - "rows group under auditioned voices and search results": a shortlisted voice and a search result → both headings present, each voice under the right one; no "search results" heading before any search.
  - "a saved direction draft survives reload": seed localStorage, mount, textarea carries it.
- [ ] **Step 2: Implement the reflow** per Global Constraints: section reorder; `actError` becomes `{ voiceId: string | null; message: string } | null` rendered in-row (page top only for `voiceId: null`); group split (a voice with a shortlist entry, job, or take is "auditioned voices"; search-only rows are "search results"); `fileLive` banner line; preview/take labels; prefill-once effect for pasted lines plus the changed-lines note; direction draft in localStorage, removed when the cast's file job lands done.
- [ ] **Step 3: Full client file green, then whole console suite + typecheck.**
- [ ] **Step 4: Commit.**
