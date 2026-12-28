# The `over` mark — rulings taken during execution, and what is deferred

**Plan:** `docs/plans/2026-12-26-over-fx-mark.md`. **Spec:** `docs/specs/2026-12-26-over-fx-mark-design.md`. **Branches:** `over-fx-mark`, executed 2026-12-26 (PR #140), and `over-fx-followups`, executed 2026-12-26 and 2026-12-27 (`docs/plans/2026-12-26-over-fx-mark-followups.md`; rulings R-10 to R-15), and `config-load-signals`, executed 2026-12-27 (`docs/plans/2026-12-27-config-load-signals.md`; rulings R-16 onward), and `script-check-names`, executed 2026-12-28 (`docs/plans/2026-12-28-script-check-names.md`; rulings R-20 and R-21). This file is the durable record of the decisions the controller took while the plan ran, and of the items the reviews raised that this branch does not do. The SDD ledger they were first written in (`.superpowers/sdd/2026-12-26-over-fx-mark/progress.md`) is git-ignored scratch.

## 1 · Rulings (R-00 … R-21)

- **R-00 (baseline).** The engine suite failed on main before this branch: `scripts/publish-kit.py:74` reads `publish.playlists` (PR #139) and the config row table had no row. Task 1 edits that table, so it added the row (`requiredBy: "none"`, default `{}`). An in-kind one-line fix, called out in its commit.
- **R-01 (Task 3).** The legend's non-main speakers are sorted by **tag**, not by display name, so the alphabetical order is the order the reader sees (`[DOCK HAND PIM] [VALE] [WARDEN]`; by name "The Warden" would precede "Vale"). The spec said "alphabetically" without naming the key.
- **R-02 (global constraint).** The show-name grep already prints 100 hits on main (`scripts/tests/test_elevenlabs_*.py`, `test_audition_*.py`, `scripts/tests/fixtures/audition/*`, `console/test/casting.test.ts:234,238` — the December ElevenLabs and audition PRs). That debt is main's. The rule for this branch is "the diff adds no hit", and it adds none (98 on the branch head against 100 on main).
- **R-03 (Task 4).** The legend's two example tags come from the **main-cast** speakers (spec §5.6: "the first two names of the show's main cast after the narrator"), falling back to the whole list when none is main, then to `NAME`. The plan's step text said "first two speakers in list order", which contradicted its own test.
- **R-04 (Task 5).** The plan's page test named the tag `OPHA`, a show name the grep forbids; the implementer substituted `VALE`.
- **R-05 (fix wave F1).** With an unreadable, absent or malformed cast index the script-gate check answers **no findings at all** (spec §5.7's wording), not "the index knows nobody": the cast guard stops on the bad index anyway, and a list of every tag with an Add button would be worse than silence.
- **R-06 (fix wave F6).** `over`, the name and the preset are all matched without regard to case; the prompt said "`over` is lowercase" while the gate check accepted any case, and the check's behaviour is the law.
- **R-07 (fix wave, reviewer's Minor 9).** A paragraph-opening bracket whose first character is a letter is a tag, so `[sic]` at a paragraph start is flagged as the unknown speaker "Sic". Accepted: a bracket at a paragraph start is where tags live. No code change; one pinning test.
- **R-08 (Ryan, 2026-12-26 later: "yes flag it").** A tag that resolves to a cast entry with no usable voice **is a finding**. Before this ruling `[HARROW]` on Dead Light (a location entry) passed the script-gate check and failed the run at tts-script after the approval. The finding's `why` is `"no-voice"`, its sentence is "who is in the cast but has no LOCKED voice", and its Add button declares the entry speaks in the outline so the casting stop asks for the voice. Only an outline line tagged `speaks` silences either kind of speaker finding. Spec §5.7 amended; built by `docs/plans/2026-12-26-over-fx-mark-followups.md` Task 1.
- **R-09 (Ryan, 2026-12-26 later: "re-read the table on each request").** The legend route and the script-gate check **read `showrunner.json` on every request** through the engine's `loadShowConfig`, falling back to the config loaded at startup when the file does not load. The rest of the console still reads the config once at startup. Spec §5.6 and §5.7 amended; built by the follow-ups plan's Task 2.

- **R-10 (follow-ups, Task 3 baseline).** The tools suite failed on main before the follow-ups branch: the config row table carried `publish.playlists` (R-00) but the template show's `showrunner.json` in `tools/src/init/config.ts` had no such key, so "resolves every SHOW_CONFIG_KEYS path to a defined value" failed. The template's `publish` group gained `playlists: {}` as an in-kind fix (commit f51611f).
- **R-11 (follow-ups, whole-branch review Minor 1).** A tag can reach a cast entry by its **index key** rather than its display name (the migration files "Dock Hand Pim" under `pim`). An outline `## Cast` line that resolves through `castKey` to the same entry now silences the finding when tagged `speaks`, and names the `no-voice` finding when not, so "Add" rewrites that line (`- Pim (recurring, speaks)`) instead of appending `- Dock Hand Pim (guest, speaks)` as a second line for one seat. This is the cast guard's own resolution rule. Spec §5.7 amended in the fix wave of 2026-12-27.
- **R-12 (follow-ups, whole-branch review Minor 2).** The approve confirm at the script gate reads "The script still names N speaker(s) or preset(s) that is/are not ready. Approve anyway?" A voiceless entry is known to the show, so the older "unknown" was false for it. Spec §5.7 amended in the fix wave of 2026-12-27.
- **R-13 (follow-ups, whole-branch review, declined items).** Two spec requirements the reviewer questioned are **not changed** on this branch and go to Ryan (§2.1 below): an empty or non-string `fxPresetNotes` note refuses the whole show at load (spec §5.2), and a `showrunner.json` that fails to load falls back to the startup table with no visible signal on the editor or the Gate page (spec §5.6, "never to an error").
- **R-14 (follow-ups, whole-branch review triage).** Of the eight minors the four task reviews deferred, two were fixed in the 2026-12-27 fix wave (a false comment on the `CONFIG` test fixture; the unanchored "every show so far" on `BEAT_SECONDS`) and six stay deferred (§2.2 and §2.3 below).
- **R-15 (follow-ups, fix wave).** The fix wave's two commits were reworded by the controller to carry the session's standing `Co-Authored-By` trailer; the trees are identical to the fixer's commits, so no re-review of the rewording was needed.

- **R-16 (config load signals, whole-branch review).** The reviewer's two Minors were fixed in one wave although it said "ready to merge": `tools/test/config.test.ts` asserts `loaded.warnings` is `[]` after the scaffold is loaded, because that test's refusal path was the only guard against a bad note in the template show and the loader no longer refuses; and `.marks-legend > p` gets the box's own margin. Cost if wrong: one fixer and one re-review seat.
- **R-17 (config load signals).** The setup worker (`console/worker/setup.ts`, the bible interview) loads the config but does **not** write `ShowConfig.warnings` to its log; the interview pipeline reads no preset table, and spec §5.2's "the run's worker log" means the episode worker. Deferred (§2.2). Cost if wrong: a template-show warning unseen during a bible interview.
- **R-18 (config load signals).** `scriptCheck` keeps the config `notices` when the cast index cannot be read, because that path passes `index: undefined` rather than returning early; spec §5.7's "`[]` on every early return" does not cover it and carrying the notices is the more useful behaviour. Cost if wrong: none.
- **R-19 (config load signals, Task 2 quiz).** The catch around `scriptFindings` in `scriptCheck`, which runs after the config read, also answers `notices: []`, as spec §5.7 says for every early return; the lost notice in that rare path (an index that makes the finder throw, R-05) is accepted for one rule. Cost if wrong: a fallback notice hidden while the cast index is unreadable.
- **R-20 (script-check names, controller, 2026-12-28).** The Gate page shows one row per name and the approve confirm counts rows, not paragraphs; the route keeps one finding per tagged paragraph and the grouping is a pure client projection (`standingFindings`). Taken because s02e05's gate showed fourteen identical rows and "14 speakers or presets that are not ready" for one man, `[GROTHER]`, in fourteen paragraphs, and Ryan read it as fourteen new voices. Cost if wrong: a row's `line` is lost to the page (the editor link never used it).
- **R-21 (Ryan, 2026-12-28, "Name the match in the finding").** A tag that is the trailing words of exactly one index entry's name is still a `"no-entry"` finding; the finding carries `suggest` and the row names the entry and drops the Add button. The alternative, resolving `[GROTHER]` to `Ernie Grother` wherever `castKey` runs, was declined so the tts-script prompt, the legend and the check keep one rule: a tag is the entry's full name. Cost if wrong: the showrunner retags by hand what the engine could have resolved.

## 2 · Deferred, with the reason

### 2.1 Rulings for Ryan, not taken here

None open. The two items this section held after the follow-ups branch (R-13) were ruled by Ryan on 2026-12-27 and built by `docs/plans/2026-12-27-config-load-signals.md`: a bad `fxPresetNotes` note is dropped with a warning, and a refused `showrunner.json` is named on the editor and Gate pages. Their text is kept below for the record.

The two items as they stood before that ruling:

- **A bad `fxPresetNotes` note refuses the whole show.** Spec §5.2 has the loader refuse `audio.fxPresetNotes.<NAME>` when the value is not a non-empty string, which stops console startup and every engine run over a table that only feeds a tooltip. The alternative is to drop the bad note with a warning and keep loading.
- **A refused `showrunner.json` falls back silently.** Spec §5.6 has the legend and the script-gate check answer from the startup table when the file does not load, "never to an error". The showrunner who just added a preset then sees "not in audio.fxPresets" with no hint that the file was refused; the next run names the refusal. A quiet line such as "showrunner.json did not load; showing the table from startup" would need a spec amendment.

The two items this section held on 2026-12-26 (a voiceless cast entry passing the check; the config read once at startup) were ruled the same day and are R-08 and R-09 above.

### 2.2 Console (deferred minors from the task reviews)

- Two cast entries that produce one tag ("The Warden" and "Warden" under different keys) list the tag twice in the legend; React keys on tag/preset name would warn. Harmless; untested.
- With two index entries that slug alike, `castKey` returns the first match, so the script-gate check's outline line and tag could resolve to different keys (re-review of the 2026-12-27 fix wave). Theoretical; a built index does not file two entries under one slug.
- The setup worker (`console/worker/setup.ts`) does not write `ShowConfig.warnings` to its log (R-17).
- `console/test/worker.test.ts` asserts a loader warning is present in the worker log, not that it is written exactly once.
- `console/src/pages/Edit.tsx` reads `marks.data?.notices` with an optional chain the type checker needs; `legend !== null` already implies `marks.data` is non-null.
- The notice paragraphs on the Edit and Gate pages use the sentence as the React key; two identical sentences would warn. The fallback sentence and every loader warning start differently, so the texts cannot collide today.
- No `scriptCheck` test pins a clean load's warnings or a fallback that carries startup warnings; the legend tests pin both through the shared `currentShow`.
- `endsWith("script.md")` also matches `my-script.md` (spec-mandated rule).
- The Add button is not disabled while its own POST is in flight; the route is idempotent, so a double click costs a second write and notice.
- `cast-line` writes and publishes even when the outline text is unchanged.
- A CRLF outline gets a bare-`\n` cast line (mixed endings); an empty outline gets two leading blank lines. The parser tolerates both; no Dead Light outline is CRLF.
- No test that `confirm === true` lets the approve POST through; no route test of a repeat add's idempotence; no test of the typo link's notes confirm.
- `editTo` is computed by an IIFE inline in JSX.
- `console/test/script-marks.test.ts` test title says "by name" where R-01 made it tag order.
- The `script-marks.ts` module doc comment attaches to `DEFAULT_PAUSE_RANGE` rather than standing alone.
- `console/src/pages/Gate.tsx` has one doc-comment line over the file's width (follow-ups Task 1).
- No test pins `scriptCheck`'s fallback to the startup config when `showrunner.json` does not load; the `scriptMarks` fallback test covers the shared `currentShow` helper (follow-ups Task 2).
- The plain-tag, over-tag and speaker-tag hover texts are asserted in the projection test but not on the rendered editor page; the page test pins `[BEAT]` and the COMMS preset, which proves the title attribute is bound (follow-ups Task 4).
- `projections.ts`'s `tag()` and `name()` legend helpers could be one helper (follow-ups Task 4).
- "Add" for a `no-voice` finding on an entry with no outline line appends `(guest, speaks)` even when the entry's `kind` is recurring; `build_seat` keeps the index's `kind`, so nothing downstream reads the wrong value (spec §5.7 wording).
- An index entry with a LOCKED voice but `speaks: false` is reported as `no-voice`, Add writes `speaks` into the outline, and the Casting page then does not list it, so the quiet line "The casting stop will ask for the voice." would be wrong for that one case. `scripts/cast-index-build.py` sets `speaks` whenever a voice block exists, so a built index does not produce the state.
- `currentShow` hands `loadCastIndex` the re-read config's `cast.index` while `castingNeeds` uses the startup config's; they disagree only if the cast index is moved while the console runs.

### 2.3 Engine, scripts, templates

- `engine/test/show-config.test.ts` does not pin `fxPresets: null` as the whole table (the loader refuses it; untested).
- `scripts/tests/test_validate_manifest.py` comment says "was read aloud" for the pre-fix behaviour; "would be read aloud" is clearer.
- The widened leak regex also fails a capitalised editorial bracket in spoken prose (`[Laughs]`). Chosen on purpose; untested.
- `engine/test/show-config.test.ts` does not pin that an array `fxPresetNotes` table is refused; the shared `isRecord` refuses arrays and the `fxPresets` test covers that path (follow-ups Task 3).
- `tools/src/init/config.ts` has one comment line over the file's width (follow-ups Task 3).
- `engine/src/show-config.ts`'s `ShowConfig.audio` doc comment says the loader validates "exactly one key" inside the group; `fxPresetNotes` is also materialised (and since 2026-12-27 warned on), so the comment undercounts.
- `tools/src/init/init.ts` and `tools/src/bible-check.ts` load the config and print no `warnings`; spec §5.2 names only the worker log and the legend as the places a warning is shown.
