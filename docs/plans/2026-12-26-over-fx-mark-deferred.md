# The `over` mark — rulings taken during execution, and what is deferred

**Plan:** `docs/plans/2026-12-26-over-fx-mark.md`. **Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md`. **Branch:** `over-fx-mark`, executed 2026-12-26. This file is the durable record of the decisions the controller took while the plan ran, and of the items the reviews raised that this branch does not do. The SDD ledger they were first written in (`.superpowers/sdd/2026-12-26-over-fx-mark/progress.md`) is git-ignored scratch.

## 1 · Rulings (R-00 … R-07)

- **R-00 (baseline).** The engine suite failed on main before this branch: `scripts/publish-kit.py:74` reads `publish.playlists` (PR #139) and the config row table had no row. Task 1 edits that table, so it added the row (`requiredBy: "none"`, default `{}`). An in-kind one-line fix, called out in its commit.
- **R-01 (Task 3).** The legend's non-main speakers are sorted by **tag**, not by display name, so the alphabetical order is the order the reader sees (`[DOCK HAND PIM] [VALE] [WARDEN]`; by name "The Warden" would precede "Vale"). The spec said "alphabetically" without naming the key.
- **R-02 (global constraint).** The show-name grep already prints 100 hits on main (`scripts/tests/test_elevenlabs_*.py`, `test_audition_*.py`, `scripts/tests/fixtures/audition/*`, `console/test/casting.test.ts:234,238` — the December ElevenLabs and audition PRs). That debt is main's. The rule for this branch is "the diff adds no hit", and it adds none (98 on the branch head against 100 on main).
- **R-03 (Task 4).** The legend's two example tags come from the **main-cast** speakers (spec §5.6: "the first two names of the show's main cast after the narrator"), falling back to the whole list when none is main, then to `NAME`. The plan's step text said "first two speakers in list order", which contradicted its own test.
- **R-04 (Task 5).** The plan's page test named the tag `OPHA`, a show name the grep forbids; the implementer substituted `VALE`.
- **R-05 (fix wave F1).** With an unreadable, absent or malformed cast index the script-gate check answers **no findings at all** (spec §5.7's wording), not "the index knows nobody": the cast guard stops on the bad index anyway, and a list of every tag with an Add button would be worse than silence.
- **R-06 (fix wave F6).** `over`, the name and the preset are all matched without regard to case; the prompt said "`over` is lowercase" while the gate check accepted any case, and the check's behaviour is the law.
- **R-07 (fix wave, reviewer's Minor 9).** A paragraph-opening bracket whose first character is a letter is a tag, so `[sic]` at a paragraph start is flagged as the unknown speaker "Sic". Accepted: a bracket at a paragraph start is where tags live. No code change; one pinning test.

## 2 · Deferred, with the reason

### 2.1 Rulings for Ryan, not taken here

- **A tag that resolves to a cast entry with no usable voice passes the script-gate check.** Dead Light's index has eleven entries that are places or silent (`harrow`, `relic`, `coalvane`, …). A hand-typed `[HARROW] "…"` resolves through `castKey`, so the check is silent, and the run fails at tts-script — the failed run spec §2 says should be a question. Widening the finding to "resolves to an entry that is not a speaker with a LOCKED voice, and the outline does not declare it speaks" is a spec change (§5.7) and needs Ryan's ruling. Found by the whole-branch review of 2026-12-26.
- **The console reads `showrunner.json` once, at startup** (`console/server/show.ts`). A preset added to `audio.fxPresets` reaches the tts-script agent on its next run but reaches the gate check and the editor legend only after a console restart. Either re-read the table per request in `scriptMarks`/`scriptCheck`, or say "restart the console" in the finding's sentence.

### 2.2 Console (deferred minors from the task reviews)

- Two cast entries that produce one tag ("The Warden" and "Warden" under different keys) list the tag twice in the legend; React keys on tag/preset name would warn. Harmless; untested.
- `endsWith("script.md")` also matches `my-script.md` (spec-mandated rule).
- The Add button is not disabled while its own POST is in flight; the route is idempotent, so a double click costs a second write and notice.
- `cast-line` writes and publishes even when the outline text is unchanged.
- A CRLF outline gets a bare-`\n` cast line (mixed endings); an empty outline gets two leading blank lines. The parser tolerates both; no Dead Light outline is CRLF.
- No test that `confirm === true` lets the approve POST through; no route test of a repeat add's idempotence; no test of the typo link's notes confirm.
- `editTo` is computed by an IIFE inline in JSX.
- `console/test/script-marks.test.ts` test title says "by name" where R-01 made it tag order.
- The `script-marks.ts` module doc comment attaches to `DEFAULT_PAUSE_RANGE` rather than standing alone.

### 2.3 Engine, scripts, templates

- `engine/test/show-config.test.ts` does not pin `fxPresets: null` as the whole table (the loader refuses it; untested).
- `scripts/tests/test_validate_manifest.py` comment says "was read aloud" for the pre-fix behaviour; "would be read aloud" is clearer.
- The widened leak regex also fails a capitalised editorial bracket in spoken prose (`[Laughs]`). Chosen on purpose; untested.
