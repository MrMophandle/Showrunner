# Cast Audition Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the ElevenLabs cast-audition workflow: a console Casting page (library search, free preview clips, shortlists), `scripts/audition.py` (render real lines through the production chain; file the LOCKED seat), the `audio.castingLanguage` pin, and the retirement of the dead clone-WAV picker.

**Architecture:** The console gains one new server module (`casting.ts`) and one new page (`Casting.tsx`) that browse ElevenLabs' shared-voice library and write shortlists under `Production/casting/<slug>/`. A new Python script (`audition.py`) renders shortlisted voices on the character's real script lines through the existing engine seam (`scripts/lib/engines/elevenlabs.py`) and files the approved seat into `Canon/cast.json`. The clone-WAV casting path (guest-refs picker, `design-voice.py`, `audio.guestRefsDir`) is deleted.

**Tech Stack:** TypeScript (engine, console server on Hono, React pages), Python under `uv run --project scripts` with pytest in `scripts/tests/`, ElevenLabs REST (`/v1/shared-voices`, `/v1/voices/add`, TTS via the engine seam).

**Spec:** `docs/specs/2026-12-13-cast-audition-design.md` (approved 2026-12-13). The casting-stop spec `docs/specs/2026-10-31-the-casting-stop-design.md` is historical background; where they disagree, the 2026-12-13 spec wins.

## Global Constraints

- `ELEVENLABS_API_KEY` comes from the process environment only; it is never written to any file, test fixture, or log, and the browser never sees it (spec §3).
- Preview clips are the vendor's public `preview_url` MP3s; browsing and previewing must spend zero credits and zero API-key calls from the page (spec §1, §5.2).
- Audition renders go through `lib.engines.elevenlabs.make()` — markup prep, pronunciation dictionary, `pcm_24000` — never a bare API call (spec §2 goal 3).
- fx is a per-seat ffmpeg `-af` string applied exactly as `scripts/tts-generate.py:83-93` applies it; no vendor `audio_effects` value is ever written to `Canon/cast.json` (spec §1).
- A billed generation (any 2xx) is never re-issued as a retry; the transport's own 429/5xx retry in `lib/engines/elevenlabs.py:_post` is the only legal retry (spec §3).
- The workflow never picks a voice: `audition.py file` runs only with an explicit `--voice` (spec §2 anti-goals).
- `Canon/cast.json` is written by tooling only, committed via `scripts/git-commit.py` (spec §3, §6.35).
- Language pin: every shared-voice search carries `language` from `audio.castingLanguage`, default `"en"` (spec §6.1).
- New-show config parity: every `SHOW_CONFIG_KEYS` path must be emitted by `tools/src/init/config.ts` (`tools/test/config.test.ts` "resolves every SHOW_CONFIG_KEYS path" enforces it).
- Commits end with `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## Review Focus

1. Search route with `ELEVENLABS_API_KEY` unset → a plain 503 JSON line naming the missing variable, not a crash or a stack trace. (Test in Task 5.)
2. A shortlist or takes request whose `:slug` carries path characters (`../`, `/`, `.`) → 400, nothing written or read outside `Production/casting/<slug>/`. (Test in Task 5.)
3. `audition.py render` for a character whose name never appears in the episode script → exits non-zero asking for `--text`, renders nothing, spends nothing. (Test in Task 3.)
4. `audition.py file --force` over a LOCKED seat → prints the voice_id it replaces and **drops the stale `gain_db`**, so the recast seat cannot ship the old voice's loudness. (Test in Task 4.)
5. Loser cleanup where a losing candidate's voice_id equals another seat's filed voice → that voice is skipped, kept in the account, and the skip is logged. (Test in Task 4.)

---

### Task 1: Config — `audio.castingLanguage` in, `audio.guestRefsDir` out

**Files:**
- Modify: `engine/src/show-config.ts` (row at :108, `checkGuestRefsDir` at :163-205 and its call in `loadShowConfig`; new row beside the other audio keys)
- Modify: `tools/src/init/config.ts` (audio block ~:88-103: delete `guestRefsDir`, add `castingLanguage: "en"`)
- Modify: `tools/test/fixtures/harbor-check-context.json` (:61 drops `guestRefsDir`)
- Test: `engine/test/show-config.test.ts` (:76-111 is the guestRefsDir block)

**Interfaces:**
- Produces: `SHOW_CONFIG_KEYS` row `{ path: "audio.castingLanguage", requiredBy: "none", default: "en", readBy: "console/server/casting.ts (library search pin); scripts/audition.py grows no search in this plan" }`. Tasks 3 and 5 read the value as `show.audio?.["castingLanguage"] ?? "en"` / `cfg["audio"].get("castingLanguage", "en")`.

- [ ] **Step 1: Rewrite the guestRefsDir tests as their absence, and add the new row's test**

In `engine/test/show-config.test.ts`, delete the `it("refuses a bad audio.guestRefsDir at load…")` block and add:

```ts
it("audio.castingLanguage defaults to en and audio.guestRefsDir is gone", async () => {
  const cfg = await loadShowConfig(await root(good));
  expect(SHOW_CONFIG_KEYS.some((k) => k.path === "audio.castingLanguage")).toBe(true);
  expect(SHOW_CONFIG_KEYS.some((k) => k.path === "audio.guestRefsDir")).toBe(false);
  // a config still carrying the retired key loads fine — unknown keys are tolerated
  await expect(loadShowConfig(await root({ ...good, audio: { sampleRate: 48_000, guestRefsDir: "Production/{episodeId}/guest-refs" } }))).resolves.toBeDefined();
});
```

- [ ] **Step 2: Run it to see it fail** — `npm test -w engine -- show-config` fails on the new assertions.
- [ ] **Step 3: Implement** — delete the guestRefsDir row, `checkGuestRefsDir`, and its `loadShowConfig` call site; add the castingLanguage row (prose per the Interfaces block). In `tools/src/init/config.ts` swap the keys. Update the harbor fixture.
- [ ] **Step 4: Verify** — `npm run build -w engine && npm test -w engine && npm run build -w tools && npm test -w tools` all green (the tools config test proves init emits the new key).
- [ ] **Step 5: Commit** — `git add -A engine tools && git commit -m "feat: audio.castingLanguage pin; retire audio.guestRefsDir"`.

### Task 2: Console — retire the clone-WAV take picker

**Files:**
- Modify: `console/server/gates.ts` (delete `castingOf` :189-220, `guestRefsDirOf` :150-180, the `casting-gate` artifact case :101-121's guest-refs listing, the `casting` field on the gate view :267-302)
- Modify: `console/server/artifacts.ts` (delete `applyCastingPicks` :300-398 and its call site)
- Modify: `console/src/pages/Gate.tsx` (AudioArtifact :205+ loses its `casting`/`picks`/`onPick` props and the pick radios; the :239 "no candidate takes" line goes; approve no longer blocks on picks)
- Modify: `console/test/registry.test.ts` (:274 stops configuring guestRefsDir)
- Delete: `console/test/casting-picks.test.ts`
- Test: `console/test/gates.test.ts` (or the nearest existing gate-view suite)

**Interfaces:**
- Produces: a `GateView` with no `casting` field; the casting-gate's artifact is the TTS script file alone. Task 6's gate copy describes this.

- [ ] **Step 1: Write the failing pin** — in the gate-view suite: `expect(view).not.toHaveProperty("casting")` for a casting-gate fixture, and an approve with no picks succeeds.
- [ ] **Step 2: Run to see the suite's current casting expectations fail** — `npm test -w console` (the deleted test file's expectations disappear with it; the new pin fails before the code change).
- [ ] **Step 3: Implement the deletions** listed under Files. The runner's answer-payload passthrough (`engine/src/runner.ts:89-92`) is untouched — an answer simply carries no picks.
- [ ] **Step 4: Verify** — `npm test -w console` green; `npm run typecheck` green.
- [ ] **Step 5: Commit** — `git add -A console && git commit -m "feat: retire the clone-WAV casting picker"`.

### Task 3: `audition.py render`

**Files:**
- Create: `scripts/audition.py`
- Delete: `scripts/design-voice.py`
- Test: `scripts/tests/test_audition_render.py` (+ a small `scripts/tests/fixtures/audition/` show tree: `showrunner.json`, `Canon/cast.json`, `Episodes/s09e01/{outline.md,script.md}`)

**Interfaces:**
- Consumes: `lib.engines.elevenlabs.make(cast, ctx)` → `synth(text, c, delivery, seed, i)`; `lib.showconfig`; `lib.castindex`.
- Produces (Task 4 and Task 5 rely on these):
  - CLI: `audition.py render --character <slug> [--voice <id-or-url>] [--show-root <path>] [--episode <id>] [--text <file>] [--fx "<chain>"] [--lines N(default 3)]` — with `--voice` omitted, every voice in the character's `shortlist.json` renders; with it, just that one.
  - `parse_voice_ref(ref: str) -> str` — a bare id passes through; an elevenlabs.io URL yields its `voiceId` query param or last path segment.
  - `extract_lines(script_md: str, display_name: str, n: int) -> list[str]` — quoted spans from paragraphs where the name appears outside quotes; longest `n`; `[]` when none.
  - `ensure_voice(voice_id: str, owner_id: str | None, log: dict) -> None` — tries the account first; on the not-in-account failure adds via `POST /v1/voices/add/{owner_id}/{voice_id}` (owner from the shortlist entry or a shared-voices lookup), records `{"added": true, "slots_note": <verify §7>}` in the log.
  - Files: takes at `Production/casting/<slug>/<voice_id>-take<N>.wav`; log appended at `Production/casting/<slug>/audition-log.json` with shape `{"auditions": [{"voice_id", "name", "public_owner_id", "added", "date", "lines", "fx", "verdict": null}]}`; shortlist read from `Production/casting/<slug>/shortlist.json` when `--voice` is omitted (shape pinned in Task 5).

- [ ] **Step 1: Write the failing tests** — `test_parse_voice_ref_url_and_bare_id`, `test_extract_lines_finds_quoted_spans_for_named_speaker` (fixture paragraph shaped like the show's prose: `"Thank you," said Ilvaren.` / `Ilvaren continued, "…"`), `test_extract_lines_empty_for_unnamed_character`, `test_render_refuses_with_no_lines_and_no_text` (monkeypatched `el.make` asserts it was never called), `test_render_applies_fx_and_writes_log` (synth monkeypatched to a short array; ffmpeg invocation captured via monkeypatched `subprocess.run`; log shape asserted).
- [ ] **Step 2: Run to fail** — `uv run --project scripts pytest scripts/tests/test_audition_render.py -v`.
- [ ] **Step 3: Implement render** — argparse mirroring `elevenlabs-setup.py` (`--show-root` default cwd); fx applied exactly as `tts-generate.py:83-93` (ffmpeg `-af`, then no gain for an unfiled voice); the engine seam does everything else. Delete `scripts/design-voice.py`.
- [ ] **Step 4: Run to pass**, then the whole suite: `uv run --project scripts pytest scripts/tests -q`.
- [ ] **Step 5: Commit** — `git add scripts && git commit -m "feat: audition.py render; retire design-voice.py"`.

### Task 4: `audition.py file`

**Files:**
- Modify: `scripts/audition.py`
- Test: `scripts/tests/test_audition_file.py`

**Interfaces:**
- Consumes: Task 3's log and CLI frame; `lib.castindex` read/write; `git-commit.py <episode> --message <text> [--show-root <path>] -- <path>...`; `elevenlabs-setup.py calibrate --seat <slug> --show-root <path>`.
- Produces: `file --character <slug> --voice <id> --direction "<text>" [--fx "<chain>"] [--model <id>] [--no-calibrate] [--keep-voices] [--force]`. The written seat: full entry when absent (`name`/`kind`/`speaks` from the outline's `- <Name> (<tags>)` line, `debut` = the episode), `voice {voice_id, direction, fx?, model?}`, `status "LOCKED"`.

- [ ] **Step 1: Write the failing tests** — `test_file_creates_full_entry_from_outline` (fixture outline carries `- Marle Venn (guest, speaks)`; asserts name/kind/speaks/debut/LOCKED), `test_file_refuses_locked_seat_without_force`, `test_file_force_drops_stale_gain_db_and_prints_old_voice` (Review Focus 4), `test_file_promotes_silent_seat_with_loud_print` (fixture seat `voice: null, silent: true`), `test_file_warns_on_missing_sheet_but_files`, `test_file_cleanup_skips_voice_filed_on_another_seat` (Review Focus 5; DELETE calls captured by monkeypatched transport, the shared voice_id untouched), `test_file_runs_calibrate_and_git_commit` (subprocess argv captured; `--no-calibrate` skips the first).
- [ ] **Step 2: Run to fail.**
- [ ] **Step 3: Implement** — losers = log entries with `added: true` whose voice_id is neither the filed pick nor any seat's `voice.voice_id`; removal via `DELETE /v1/voices/{voice_id}` through `el.transport`; verdicts written back into the log (`"filed"` / `"removed"` / `"kept"`); commit message `cast: <slug> voiced (<voice name>)` over `Canon/cast.json` + the log.
- [ ] **Step 4: Run to pass**, whole python suite green.
- [ ] **Step 5: Commit** — `git add scripts && git commit -m "feat: audition.py file — seat filing, calibrate, loser cleanup"`.

### Task 5: Console server — the casting routes

**Files:**
- Create: `console/server/casting.ts`
- Modify: `console/server/app.ts` (mount the four routes beside the bible block ~:1079)
- Test: `console/test/casting.test.ts`

**Interfaces:**
- Consumes: engine barrel exports `parseCastSection`, `slugName`, `loadCastIndex`, `castKey`, `voiceReady`; `show.audio?.["castingLanguage"] ?? "en"` (Task 1).
- Produces (Task 6 fetches these):
  - `GET /api/shows/:show/casting` → `{ needs: [{slug, name, episodeId, tags}] }` — every outline speaker whose index entry is missing or not `voiceReady`.
  - `GET /api/shows/:show/casting/search?q=…&gender=…&age=…&accent=…` → `{ voices: [{voice_id, public_owner_id, name, description, labels, preview_url}] }`, proxied from `GET /v1/shared-voices` with `language` pinned and `page_size` capped at 30; 503 `{error}` when the key env is unset.
  - `POST /api/shows/:show/casting/:slug/shortlist` body `{voices: [...]}` → writes `Production/casting/<slug>/shortlist.json` as `{written_at, voices}`; slug must match `/^[a-z0-9-]+$/`, else 400.
  - `GET /api/shows/:show/casting/:slug/takes` → `{takes: [{file, voice_id}], log}`; `GET …/takes/:file` streams the WAV (basename-only, `.wav`/`.mp3`, under that directory, else 400).

- [ ] **Step 1: Write the failing tests** — needs rows from a fixture show (one unfiled speaker, one filed, one silent — only the unfiled appears); search proxy (transport mocked) pins the language param and the trimmed row shape; missing-key 503 (Review Focus 1); slug fence 400s on `..%2F` and on `the/slug` (Review Focus 2); shortlist write-then-read round-trip; takes listing and a 400 on `takes/../../secret.wav`.
- [ ] **Step 2: Run to fail** — `npm test -w console -- casting`.
- [ ] **Step 3: Implement `casting.ts`** following the fetch/fence patterns of `console/server/bible.ts` and the files route at `app.ts:1233`.
- [ ] **Step 4: Verify** — console suite + typecheck green.
- [ ] **Step 5: Commit** — `git add console && git commit -m "feat: console casting routes — needs, library search, shortlist, takes"`.

### Task 6: Casting page, rail link, and gate copy

**Files:**
- Create: `console/src/pages/Casting.tsx`
- Modify: `console/src/App.tsx` (:59 area — `<Route path="casting" element={<Casting />} />`), plus the nav component that renders the bible link (mirror its pattern)
- Modify: `engine/src/pipelines/episode.ts` (:358 refs-ready fail message gains `— cast voices from the console's Casting page`; :369 casting-gate `purpose` becomes the pre-render manifest checkpoint copy)
- Modify: `tools/templates/prompts/casting-gate.gate.md`, `tools/templates/prompts/casting-gate.reject.md` (copy rewritten: the gate confirms the TTS manifest — voices, assignments, deliveries — before the render spends credits; no takes, no picks)
- Test: `engine/test/episode-pipeline.test.ts` (message/purpose pins), `tools/test/templates.test.ts` only if it pins casting-gate copy

**Interfaces:**
- Consumes: Task 5's four routes, verbatim.

- [ ] **Step 1: Write the failing pins** — episode-pipeline test: refs-ready fail message contains `Casting page`; casting-gate purpose no longer contains `candidate voice takes`.
- [ ] **Step 2: Run to fail** — `npm test -w engine -- episode-pipeline`.
- [ ] **Step 3: Implement** — page sections per spec §5.2/§5.3: needs list (direction-free rows: name, episode, script link), search box + filter selects feeding the search route, candidate rows with `<audio>` on `preview_url` and a shortlist toggle, a per-character takes section with players on the takes route. Keep it read-mostly; the only write is the shortlist POST.
- [ ] **Step 4: Verify** — root `npm test` (engine + tools + console) green; `npm run build` green.
- [ ] **Step 5: Commit** — `git add -A engine tools console && git commit -m "feat: console Casting page; park and gate copy point at it"`.

### Task 7: Show-side pass (DeadLight2 — local commits only, never push)

**Files (in `/Users/ryanperkowski/GitHub/DeadLight2`):**
- Modify: `showrunner.json` (drop `audio.guestRefsDir`, add `audio.castingLanguage: "en"` — the ruling made explicit)
- Modify: `prompts/casting-gate.gate.md`, `prompts/casting-gate.reject.md` (the Task 6 copy, in the show's voice)
- Modify: `.gitignore` (add `Production/casting/**/*.wav` — spec §6.35: takes are scratch)

- [ ] **Step 1: Apply the three edits.**
- [ ] **Step 2: Verify** — `node tools/dist/check-prompts.js --prompts /Users/ryanperkowski/GitHub/DeadLight2/prompts --context <completed sample>` renders every prompt; a worktree `loadShowConfig` smoke against the edited showrunner.json loads.
- [ ] **Step 3: Commit by explicit path** — `git -C /Users/ryanperkowski/GitHub/DeadLight2 add showrunner.json prompts/casting-gate.gate.md prompts/casting-gate.reject.md .gitignore` then commit `config: casting language pin; casting-gate copy for the audition workflow`.

### Verify-in-build ledger (spec §7 — settle during Tasks 3-5, record in the task commits)

- One real `POST /v1/voices/add` to learn slot behavior; `ensure_voice` prints whatever is true.
- `preview_url` absence tolerated as a player-less row (Task 6 UI, Task 5 trimming keeps the field nullable).
- Vendor `audio_effects` sampling stays OUT unless a `pcm_24000` call proves filter presets compatible; nothing in this plan files one.
