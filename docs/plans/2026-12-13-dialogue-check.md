# dialogue-check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the eighth panel auditor, dialogue-check, which audits every quoted line in a draft script against the speaker's character-sheet speech rules.

**Architecture:** One new `reviewer()` panel member in the episode pipeline (engine), one new prompt+schema pair in the engine templates and in the DeadLight2 show repo, and boundary trims in three sibling prompts. Convergence rides inside the auditor's own verdict (`quote` per issue, cumulative `spent` array) because `{{prior.<id>}}` carries only the latest round.

**Tech Stack:** TypeScript (engine, tools, vitest), Markdown prompt templates, JSON schema.

**Spec:** docs/specs/2026-12-12-dialogue-check-design.md (approved 2026-12-12)

## Global Constraints

- House auditor pattern: model `medium`, tools Read/Glob/Grep, fresh context, 30-min timeout — all supplied by the `reviewer()` helper (`engine/src/pipelines/episode.ts:148`).
- Verdict shape: house schema (`pass`/`verdict`/`issues[{id,law,line,text}]`/`notes`/`prior{resolved,unresolved}`) plus per-issue `kind` ("violation"|"generic") and `quote`, plus top-level cumulative `spent` [{id,line}].
- Prompt first line, exactly: `You are the dialogue auditor for *{{show.showName}}*.`
- Convergence rules (spec §4): violations re-flag until satisfied; a generic pass is spent per line once ever (either-kind flag spends it; identity by `line` location); generic closes when `quote` leaves the script.
- Sheets reached through `Canon/cast.json`, never by globbing. Guests judged only against the outline's description; generic findings only when the outline gives them a voice. Narrator excluded. Arc-beats exemption mirrors character-check.
- Templates test pins (tools/test/templates.test.ts) bind every craft-reviewer prompt sentence-for-sentence; the engine template must satisfy them verbatim.
- Rollout lands between runs; no run is in flight (no s02e04 exists).

## Review Focus

1. The one-form schema test (templates.test.ts "six schemas are one form") must not absorb dialogue-check — its schema is deliberately extended; a separate assertion pins the extended shape.
2. `panel.resets` order in episode.ts derives from the REVIEWERS spread — the test pin must match the spread order exactly (dialogue-check last).
3. revise.md gains an eighth `{{prior.dialogue-check}}` hole — the no-other-reviewer's-prior test must still pass for every panel member.
4. `engine/src/bible.ts:69` readBy row for §Character voices: tone-check leaves, dialogue-check enters — keeps bible-check documentation truthful after the tone-check trim.
5. check-prompts must pass on the DeadLight2 prompts directory after the edits (a hole in revise.md fails every round 2 in production).

---

### Task 1: Engine pipeline wiring (Showrunner)

**Files:**
- Modify: `engine/src/pipelines/episode.ts` (REVIEWERS const; reviewer call after repetition-check; count-bearing comments)
- Modify: `engine/src/bible.ts:69` (readBy row)
- Test: `engine/test/episode-pipeline.test.ts` (steps length 65→66; reviewer-id loop; panel.reviewers; panel.resets; agent mock case; rerun pin; dialogue-check inputs assertion)

- [ ] Add `"dialogue-check"` to REVIEWERS (last) and `reviewer("dialogue-check", [script, outline, castIndex, `${canonDir}/style-guide.md`])` after repetition-check.
- [ ] Update count comments: "panel's seven"→eight (×2), "seven reviewers" in the reviewer() docstring, "seven verdicts"→eight, "ten steps"/"eleventh"→"eleven steps"/"twelfth" (J-01 note kept as history).
- [ ] bible.ts §Character voices readBy: `character-check.md, dialogue-check.md`.
- [ ] Update the test pins; run `npm test -w engine` — PASS.

### Task 2: Engine templates + templates test (Showrunner tools)

**Files:**
- Create: `tools/templates/prompts/dialogue-check.md`, `tools/templates/prompts/dialogue-check.schema.json`
- Modify: `tools/templates/prompts/tone-check.md` (drop §Character voices bullet), `character-check.md` (hand-off names dialogue-check), `revise.md` (Dialogue hole + handling sentence)
- Test: `tools/test/templates.test.ts` (CRAFT_REVIEWERS gains dialogue-check for the prompt-form tests; the one-form schema test keeps the classic six and pins dialogue-check's extended schema separately), `tools/test/fixtures/harbor-check-context.json` (results + prior entries for dialogue-check)

- [ ] Write the template prompt satisfying every pinned sentence (pass rule, citation format, notes field, line field, round-2 rule, prior accounting, stable ids, changed-scenes rule, exceptions rule, outranked-licence pair, "licenses a knowing exception", no style-guide line-number citations), plus the dialogue-specific audit standard and the quote/spent convergence rules.
- [ ] Schema: house form + `kind`+`quote` required per issue + required top-level `spent`.
- [ ] Run `npm test -w tools` — PASS.

### Task 3: DeadLight2 show prompts

**Files:**
- Create: `prompts/dialogue-check.md`, `prompts/dialogue-check.schema.json` (show copies)
- Modify: `prompts/tone-check.md`, `prompts/character-check.md`, `prompts/revise.md`
- README.md enumerates no panel list — no edit (checked 2026-12-13).

- [ ] Apply the same edits to the show copies.
- [ ] Run `node tools/dist/check-prompts.js --prompts /Users/ryanperkowski/GitHub/DeadLight2/prompts --context <sample>` after `npm run build -w tools` — zero holes.

### Task 4: Commit and push

- [ ] Showrunner branch `dialogue-check`: commit engine+tools+plan; push to origin.
- [ ] DeadLight2 (branch s02e03): commit the five prompt files by explicit path; never push (standing rule).
