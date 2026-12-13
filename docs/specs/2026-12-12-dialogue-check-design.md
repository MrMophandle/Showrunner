# dialogue-check: the eighth panel auditor — design

**Status:** APPROVED by Ryan 2026-12-12
**Decision owner:** Ryan. Approach A picked 2026-12-12 ("Lets go with A"); both finding classes ruled in 2026-12-12 ("Flag violations and generic lines both").

## Intent and why

The ElevenLabs engine swap (merged 2026-12-12, Showrunner PR #130) gave every cast
seat a voice that can act. The written dialogue is now the binding constraint on how
alive an episode sounds. Today, no reviewer reads the character sheets' speech rules
line by line: `prompts/character-check.md` audits behavior and explicitly waves
vocal register off to "other reviewers", and `prompts/tone-check.md` checks voice
drift only against the one-line summaries in `Canon/style-guide.md` §Character
voices. The sheets' "Speech tells" and speech-governing "Behavioral invariants"
(for example Cricket's no-exclamations-ever, inverse emphasis, rotating wrong
honorifics for Trent, "Captain" dead straight to Sarn) are enforced by nobody.

Ryan's intent, in his words (2026-12-12): "when an agent creates dialog for a
character, one of the checks before I review the script [is] to see if the dialog
fits the personality of the character." This is a pipeline feature for episodes in
flight, from the next episode onward.

## Goals

1. Every quoted line in a draft script is audited against the speaker's own canon:
   the sheet's "Speech tells", the speech-governing entries of "Behavioral
   invariants", the relationship-specific speech patterns, and the style guide's
   registered voice line.
2. Two finding classes, both blocking:
   - **violation** — the line breaks a written speech rule. Cited as
     `<law file>:<section>`, like every other auditor's findings.
   - **generic** — the line breaks no rule but fails the any-mouth test (it could
     be reassigned to another named character and nobody would notice), the
     speaker's sheet offers a concretely sharper shape, and the finding cites the
     specific tell that offers it.
3. Findings are fixed by the existing revise loop before the script reaches Ryan at
   script-gate. No new human stop.
4. The panel record shows dialogue findings under their own auditor id, legible at
   a glance.

## Non-goals

- **No retro sweep.** s02e01–e03 are done episodes (Ryan, 2026-12-12: "I don't
  need to revisit 'done' episodes"). The auditor joins the pipeline for the next
  episode onward.
- **Narration is untouched.** The narrator's register belongs to tone-check and
  the style guide. dialogue-check reads quoted speech only.
- **The performance layer is untouched.** Deliveries and per-seat direction are
  governed by `prompts/tts-script.md` (rewritten in the engine-swap's Task 10) and
  the cast index. This auditor judges the words on the page.

## Anti-goals (failure even if it "works")

- An auditor that chases its own taste through endless rewrites. The convergence
  rule below is load-bearing.
- A panel that homogenizes guests into sounding like leads. A guest with no sheet
  is judged only against the outline's description of them, and gets **generic**
  findings only when the outline actually gives them a voice.
- An auditor that writes dialogue. dialogue-check flags and cites; the reviser
  writes. A finding may sketch the shape the sheet suggests; it never supplies the
  finished line.

## Constraints

- House auditor pattern: single concern, fresh context, model `medium`, tools
  Read/Glob/Grep, 30-minute ceiling (`episode.ts` `reviewer()` helper).
- Verdict shape: `pass` / `verdict` / `issues[]` / `notes[]` / `prior{resolved,
  unresolved}` with stable issue ids across rounds (house schema shape;
  `character-check.schema.json` is the model).
- Prompt conventions: first line `You are the <role> for *{{show.showName}}*.`
  (matched exactly by `tools/test/templates.test.ts`); the directory must pass
  `node tools/dist/check-prompts.js --prompts <dir> --context <sample>`.
- The REVIEWERS list is pinned in `engine/test/episode-pipeline.test.ts` at six
  sites (lines 50, 57, 65, 66, 389, 481 at time of writing); all update.
- A reviewer's only cross-round memory is `{{prior.dialogue-check}}`, which carries
  the latest round's verdict only (`roundExtras` in `agent-step.ts`). Any state the
  auditor needs across more than one round must ride inside its own verdict.
- Sheets are reached through `Canon/cast.json` (the index), never by globbing
  `Canon/characters/` — same rule character-check states.

## Approaches considered

- **A — new eighth panel auditor (picked, Ryan 2026-12-12).** New
  `dialogue-check.md` + `dialogue-check.schema.json` in DeadLight2 `prompts/`; one
  REVIEWERS entry and one `reviewer()` line in `episode.ts`; boundary trims in two
  sibling prompts. Costs one more medium-model agent per panel round and a small
  engine change. Keeps the single-concern pattern and a legible panel record.
- **B — extend tone-check (rejected).** Prompt-only and cheaper to land, but makes
  one auditor carry two unrelated concerns, grows an already-long prompt, and a
  flat Cricket line would surface as a "tone" failure in the panel record.
- **C — standalone gate after the panel (rejected).** Adds a human stop Ryan did
  not ask for; his stated intent is that this is handled before his review.

## The design

### 1. Engine (Showrunner)

- `engine/src/pipelines/episode.ts:56` — add `"dialogue-check"` to `REVIEWERS`.
- Add the reviewer wiring:
  `reviewer("dialogue-check", [script, outline, castIndex, `${canonDir}/style-guide.md`])`.
  The panel's `reviewers` and `resets` derive from the REVIEWERS spread and pick
  the new member up automatically.
- Update the five pinned expectations in `engine/test/episode-pipeline.test.ts`.

### 2. DeadLight2: `prompts/dialogue-check.md`

Role line: `You are the dialogue auditor for *{{show.showName}}*.`

Read order (mirrors character-check's):
1. The draft script and the outline — note `## Arc beats`: declared deviations are
   licensed, for speech as for behavior. A character speaking off-pattern as a
   declared arc beat is not a finding; verify the script executes the declared
   deviation, not a broader one.
2. `Canon/cast.json`, then the sheet of every character who has a quoted line,
   read from the index. For a guest with no sheet, the outline's description.
3. `Canon/style-guide.md` §Character voices.

Audit, per quoted line:
- **violation** when the line breaks a written rule of the speaker's speech: the
  sheet's "Speech tells", any "Behavioral invariants" entry that governs speech,
  a relationship-specific speech pattern (who is needled, who is addressed how),
  or the style guide's registered voice line. The `law` field cites the file and
  section.
- **generic** when all three hold: the speaker has a sheet with speech tells; the
  line passes the any-mouth test; and the sheet offers a concretely sharper shape.
  The finding names the tell and sketches the shape in one sentence. The `law`
  field cites the tell being wasted.

### 3. DeadLight2: `prompts/dialogue-check.schema.json`

House shape (`pass`, `verdict`, `issues`, `notes`, `prior`) with three additions
(all builder-check-driven, Claude's calls 2026-12-12):

- Each issue carries `kind: "violation" | "generic"` (required).
- Each issue carries `quote` (required): the flagged line's text, verbatim, at the
  moment of flagging. The house `line` field is a location ("the scene, and the
  line"); `quote` is what lets the next round detect that the text changed.
- The verdict carries a top-level `spent` array (required, may be empty): one
  `{id, line}` entry per line whose generic pass is used up, carried
  **cumulatively** — each round the auditor copies its previous verdict's `spent`
  (visible in `{{prior.dialogue-check}}`) and appends the lines it is closing this
  round. This is how the spent rule survives rounds without an engine change;
  prompt-only memory was rejected as too weak for a load-bearing rule, and an
  engine-side history store was rejected as a second mechanism for something the
  verdict can carry itself.

### 4. Convergence (load-bearing)

- A **violation** finding keeps its id and re-flags every round until the rule is
  satisfied.
- A **generic** pass is spent per line, once, ever: when dialogue-check flags a
  line — either kind — that line (identified by its `line` location, not its text)
  enters `spent`, and no future round may issue a generic finding against it,
  however it is rewritten. This also covers the violation→generic cycle the
  builder check flagged: a line rewritten to satisfy a violation cannot then be
  taste-flagged, so every line generates at most one violation thread plus at most
  one generic finding, and the loop provably ends. A line rewritten to satisfy a
  *different* auditor may still receive its first generic finding — bounded all
  the same.
- A generic finding closes when the flagged line's `quote` no longer appears in
  the script (the line changed); the reviser's new text is accepted as given.
- Severity gating matches the house: any open issue of either kind means
  `pass: false`, which feeds the revise loop as today.

### 5. Boundary trims (DeadLight2)

- `prompts/tone-check.md` — remove the `## Character voices` bullet; dialogue-check
  owns per-character voice at line level now. Tone-check keeps narration, register,
  cadence, retention contract.
- `prompts/character-check.md` — the first-paragraph hand-off ("vocal register
  belong[s] to other reviewers") names dialogue-check explicitly.
- `prompts/revise.md` — add the verdict hole
  `Dialogue (speech fit): {{prior.dialogue-check}}` beside the existing six, plus
  one handling sentence (Claude's call, builder-check-driven): a `violation` is
  fixed only when the cited rule is satisfied; a `generic` finding asks for one
  rewrite toward the cited tell — the reviser writes the line, the finding never
  supplies it.
- `prompts/README.md` — update wherever it enumerates the panel.

### 6. Rollout

Lands in the engine and the show repo together; takes effect on the next episode
run. As of 2026-12-12 no s02e04 exists under `Episodes/` or `Production/`, so no
run is in flight and no compatibility work is needed — but the change must land
**between runs** as a rule: a run resumed mid-panel after the REVIEWERS list grew
would hit a reviewer step with no verdict. Closed episodes are untouched. No
migration, no credits, no render-side change.

## What's left to the builder

- Exact prompt wording for dialogue-check.md (within the audit standard above),
  including the issue-id convention (`dlg-1`, `dlg-2`, ids stable across rounds).
- The precise sentence edits in tone-check.md and character-check.md.
- Running `check-prompts.js` against a sample context and the engine test updates.
- Whether the panel's showrunner-note prompt (if any beyond revise.md renders
  per-reviewer verdicts) needs the eighth hole — grep `{{prior.` and
  `{{results.` across `prompts/` at build time.
