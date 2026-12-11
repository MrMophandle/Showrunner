# Go back replays forward — rulings taken during execution, and what is deferred

**Plan:** `docs/plans/2026-12-11-go-back-replays-forward.md`. **Spec:** `docs/specs/2026-12-11-go-back-replays-forward-design.md` (amending spec 2026-12-09 §1). **Issue:** #127. **Branch:** `go-back-replays-forward`, executed 2026-12-11. This file is the durable record of the decisions taken while the plan ran and of what this branch deliberately does not do.

**Status:** all six tasks are built on `go-back-replays-forward`, and the whole-branch review of 2026-12-11 (two Importants, five nits) is addressed in one fix wave — R-05 through R-08 below are its rulings. The final tree passes the engine suite, the console suite, the tools suite (198) and the scripts suite (330), with every typecheck silent and the show-name grep (README `§No show's name…`) printing nothing. Pull request #129 is open for Ryan's approval — he merges, and `Showrunner-prod` pulls `main` after the merge.

## 1 · Rulings taken during execution (R-01 … R-04)

- **R-01 (Task 5).** `CastingGuest.prior` is sent **verbatim, even when the take no longer exists** — spec §4.1 originally said "present only when that take is still among the listed candidates", and §4.1 was amended during execution. The reason: §4.2's line "your earlier pick, `<path>`, is no longer among the takes" needs the path, and the page cannot name a path it was never given. The page owns the directory listing, so the page decides between pre-selecting the take and naming it as gone (`console/src/pages/Gate.tsx`, `AudioArtifact`).
- **R-02 (Task 5).** A **gone prior pick leaves the guest's radios unchecked** rather than falling back to the manifest's take: `prior` outranks `current` for the default, and falling back would select a take the showrunner decided against. The quiet line beside the group says why nothing is selected.
- **R-03 (Task 5, tightened by the review's fix wave).** The sweep line's audio clause names **exactly what the sweep deletes** — "every TTS segment" only when `tts-generate` is swept, "the mix" only when `audio-mix` is — where spec §4.2's sentence carries both unconditionally. A mix-only return must not claim a resynthesis cost the click does not incur, and an image-only return says nothing about audio.
- **R-04 (Task 2).** The sweep **deletes before any event is appended**, after every refusal. That order is crash-safe: a crash between the delete and the first append leaves the gate still open and the files gone, and a second click deletes nothing and writes the events — where append-then-delete could record a return whose stale files survived, which is the 2026-12-10 incident again. A `derived` list that cannot be computed aborts the return with nothing yet written.
- **R-05 (review, Important).** The sweep is **fenced to the show root**: `goBack` resolves every derived path and refuses the whole return, before any deletion, when one escapes — a `derived` list can be built from agent-written data (the shot list) and feeds a recursive forced delete. `generatedShotFiles` is the first layer of the same defense: a shot id carrying a path separator or `..` names no file, so a corrupt shot list cannot block the showrunner's way back either.
- **R-06 (review, Important).** **Every approved casting answer supersedes the picks before it, including an answer that carried none**: `castingOf` resets the picks on each approval rather than only overwriting them when the key is present. Approving with nothing selected is a decision too, and an older answer's pick must not come back pre-selected after it.
- **R-07 (review, nit).** The re-asked gate's message opens "This gate is asked again on the way forward, …" — a complete sentence with a named subject, per the writing rules — where the first build opened with the subjectless "Asked again …".
- **R-08 (review, nit).** The console's `RENDERERS` set is exported and a test ties it to the engine pipeline's own statement of which steps render (`cache: "never"` script steps), so a renamed renderer fails a test instead of silently dropping the "shots you made yourself are kept" line.

## 2 · Verified, worth keeping on record

- **`pipelineHash` is unchanged by `derived`.** `describePipeline` whitelists its fields and `derived` is not among them (`engine/src/pipeline.ts:209`), so a run in flight across this deploy — s02e03's run `20261205T021614Z-80hv` included — does not report "pipeline changed".
- **Old logs replay as recorded.** A `gate_returned` without `crossedGates` (every return written before this branch) replays under the superseded walk-past rule: the crossed gates keep their approvals, exactly as the showrunner experienced at the time (spec §3.1; `engine/test/gate.test.ts`, "replays a return recorded before crossedGates existed").
- **As of this branch, the casting picks ride `gate_answered.payload.picks`** (`answerGate`, spec §3.5), which supersedes R-06 of the 2026-12-09 record for the go-back case: a return that crosses `casting-gate` no longer loses the pick — the re-asked gate pre-selects it. The manifest write (`applyCastingPicks`) is unchanged.

## 3 · Deferred, with the reason

### 3.1 Engine

- **The guest-reference takes are not swept.** `Production/<ep>/guest-refs/` is not in any step's `derived`: the takes are candidates the showrunner may have recorded himself, and nothing upstream of the casting gate regenerates them on a return today. If a generated-takes step ever lands (Plan L2), its takes must be declared then, with the hand-recorded ones spared the same way the renderers spare `source: "showrunner"` shots.
- **`goBack`'s appends are still not atomic** (2026-12-09 record §2.2, unchanged by this branch). The sweep's delete-then-append makes the deletion side crash-safe; the append side's exposure is the same as before and waits on batch appends in the event log.
- **Content-keyed rendering** (hashing the text a segment was rendered from into its filename) was ruled out in the spec (§7): the sweep makes skip-if-exists safe at returns; content-keying would also make it safe at hand-edits between attempts, and is a larger change to `tts-generate.py` than issue #127 asks for.

### 3.2 Console

- **Issue #128 (artifact cache headers) is not in this branch.** The audio the operator *hears* can still be a stale buffered copy even when the bytes on disk are right — the client-side half of the 2026-12-10 incident. `serveFile` (`console/server/artifacts.ts`) still sends no `Cache-Control`; the fix is #128's own change.
- **The re-asked gate's prefix paragraph is plain text inside the message**, like the returned-from paragraph of spec 2026-12-09 — no dedicated rendering, by design (spec §4.2 last bullet).

### 3.3 Rulings for Ryan, not taken here

- **Whether a re-asked gate's *rejection* should behave differently from an ordinary rejection.** Today it runs the gate's ordinary `rerunOnReject` set and counts against the cap, exactly as spec §5 states. No case has arisen.
- **An audio preview before the script gate** (2026-12-09 record §2.4, still open).
