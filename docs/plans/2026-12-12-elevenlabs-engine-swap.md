# ElevenLabs Engine Swap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `tts-generate.py` renders episodes through an ElevenLabs engine module selected by the manifest's `engine` field, with per-model text prep, request stitching, per-voice gain, QC under a credit cap, and a season-2 manifest migration tool.

**Architecture:** Approach C (engine seam): the existing `make_synth` dispatch in `scripts/tts-generate.py:29` moves into a `scripts/lib/engines/` package (qwen3, kokoro, elevenlabs); orchestration (skip-if-exists, fx, gain, trim, manifest) stays in tts-generate.py. The ElevenLabs module speaks REST via stdlib urllib with an injectable transport for tests. QC scripts open their engine gate and meter re-render spend through a shared per-episode ledger.

**Tech Stack:** Python 3.12, numpy/soundfile (already in use), stdlib urllib + base64 (no new deps), ffmpeg, pytest (`scripts/tests/`).

**Spec:** `docs/specs/2026-12-12-elevenlabs-engine-swap-design.md` — the plan argues from it; executors read both.

## Global Constraints

- Never re-issue a billed generation call: a retry is legal only for a request that got no 2xx (e.g. HTTP 429). Any 4xx/5xx after send aborts loudly. (Spec anti-goals.)
- `ELEVENLABS_API_KEY` comes from the process environment only; never written to any file or committed anywhere.
- Output format is `pcm_24000` (lossless 24 kHz — spec decision 10); `audio.sampleRate` stays 24000.
- Default model `eleven_v4`; a cast entry's optional `model` field overrides per seat (spec decision 2).
- The qwen3 and kokoro paths keep working unchanged; no existing test may break.
- All scripts keep the `showconfig` conventions (`sc.show_root` / `sc.load` / `os.chdir(root)` / `sc.progress`) in `scripts/lib/showconfig.py:1-27`.
- Run tests with `cd scripts && python -m pytest tests/ -v` (matching existing suite layout).

## Review Focus

Each line's pinning test is added to the owning task:

1. Missing or empty `ELEVENLABS_API_KEY` → exit with a clear message before any segment renders (fail-fast like qwen3's ref check). → Task 3.
2. HTTP 429 retries the same unbilled request with backoff; any response after a 2xx is never re-sent; 5xx aborts without re-send. → Task 3.
3. Corrupt or absent `requests.json` → rendering proceeds without stitching (stitching is advisory), never crashes. → Task 4.
4. A cutoff segment whose visible text is not a prefix of `tts_text_full` → alignment slice falls back to the ratio slice instead of raising. → Task 3.
5. The multilingual_v2 seat (the-mute) must never receive square-bracket audio tags, even from the delivery mapping; v4 seats must never receive `<break>` SSML. → Task 2.

---

### Task 1: Engine seam extraction

**Files:**
- Create: `scripts/lib/engines/__init__.py`, `scripts/lib/engines/qwen3.py`, `scripts/lib/engines/kokoro.py`
- Modify: `scripts/tts-generate.py` (lines 19-65 move out; main loop lines 95-122 simplify)
- Test: `scripts/tests/test_engines_dispatch.py`

**Interfaces:**
- Produces: `engines.make_synth(engine: str, cast: dict, ctx: dict) -> Synth` where `ctx = {"base": str, "sr": int, "cfg": dict}` and `Synth = Callable[[str, dict, str | None, int, int, str | None], np.ndarray]` with signature `synth(text, c, delivery, seed=0, i=0, visible_text=None)`. Cutoff handling moves INSIDE each engine: when `visible_text` is given, the engine renders `text` (the full sentence) and returns audio sliced where `visible_text` ends. qwen3/kokoro implement the slice with the existing ratio+fade logic moved verbatim from `tts-generate.py:105-111`.
- Produces: `engines.EngineError(Exception)` — raised for engine faults; `tts-generate.py` catches it at top level and `sys.exit`s with the message.

- [ ] **Step 1: Write the failing tests** in `scripts/tests/test_engines_dispatch.py`:

```python
def test_unknown_engine_raises():
    with pytest.raises(engines.EngineError, match="unknown engine 'drama3'"):
        engines.make_synth("drama3", {}, {"base": ".", "sr": 24000, "cfg": {}})

def test_qwen3_missing_ref_fails_fast(tmp_path):
    cast = {"narrator": {"ref": "", "ref_text": ""}}
    with pytest.raises(engines.EngineError, match="narrator"):
        engines.make_synth("qwen3", cast, {"base": str(tmp_path), "sr": 24000, "cfg": {}})

def test_ratio_slice_matches_legacy():
    # engines.ratio_slice(arr, visible, full, sr) reproduces tts-generate.py:106-111:
    # n = max(sr*0.2, len(arr) * min(0.97, len(visible)/len(full) * 1.05)); 20 ms fade to zero
    arr = np.ones(24000)
    out = engines.ratio_slice(arr, "a" * 50, "a" * 100, 24000)
    assert len(out) == int(24000 * 0.525)
    assert out[-1] == 0.0
```

- [ ] **Step 2: Run tests to verify they fail** — `cd scripts && python -m pytest tests/test_engines_dispatch.py -v` → FAIL (no module `lib.engines`)

- [ ] **Step 3: Implement the package.** `engines/__init__.py` holds `EngineError`, `ratio_slice(arr, visible_text, full_text, sr) -> np.ndarray`, and `make_synth`, which dispatches: `"qwen3"` → `qwen3.make(cast, ctx)`, `"elevenlabs"` → lazy-import `elevenlabs.make(cast, ctx)` (module lands in Task 3; until then the import error surfaces as EngineError), anything else that is `"kokoro"` or absent → `kokoro.make(cast, ctx)`, any other value → `EngineError("unknown engine '...'")`. Move the qwen3 body (`tts-generate.py:31-57`, including the fail-fast ref check as EngineError not sys.exit) and kokoro body (`:59-65`) verbatim into their modules; each module's `synth` applies `ratio_slice` itself when `visible_text` is passed. Heavy imports (`mlx_audio`, `kokoro_onnx`) stay inside `make`, not module top level.

- [ ] **Step 4: Rewire `tts-generate.py`:** delete `make_synth`/`trim`'s cutoff code path, call `engines.make_synth(engine, cast, {"base": base, "sr": sr, "cfg": cfg})`, pass `visible_text=seg["text"] if cutoff else None` and the full text as `text`; keep fx, trim, write, manifest exactly as they are. Wrap `main()`'s engine calls so `engines.EngineError` exits with `tts-generate: {err}` like `sc.ShowConfigError` does (`tts-generate.py:139-142`).

- [ ] **Step 5: Run the full suite** — `cd scripts && python -m pytest tests/ -v` → all PASS (new and pre-existing).

- [ ] **Step 6: Commit** — `git add -A scripts && git commit -m "refactor: extract TTS engine seam into scripts/lib/engines (spec 2026-12-12 §Approaches, Task 1)"`

### Task 2: ElevenLabs text prep (pure functions)

**Files:**
- Create: `scripts/lib/engines/elevenlabs.py` (prep functions only in this task)
- Test: `scripts/tests/test_elevenlabs_prep.py`

**Interfaces:**
- Produces: `prepare_text(text: str, delivery: str | None, model: str) -> str`; `DELIVERY_TAGS: dict[str, str]` mapping delivery keywords to audio tags; `AUDIO_TAG_MODELS = ("eleven_v4", "eleven_v3")`.

- [ ] **Step 1: Write the failing tests:**

```python
def test_v4_delivery_prepends_tag():
    assert el.prepare_text("Hold the line.", "coldly", "eleven_v4") == "[coldly] Hold the line."

def test_v4_unmapped_delivery_uses_bracketed_phrase():
    # any delivery word not in DELIVERY_TAGS is still a legal v4 tag: bracket it verbatim
    assert el.prepare_text("x", "with dry contempt", "eleven_v4") == "[with dry contempt] x"

def test_multilingual_never_gets_brackets():   # Review Focus 5
    out = el.prepare_text("x", "coldly", "eleven_multilingual_v2")
    assert "[" not in out and "]" not in out

def test_v4_never_gets_ssml():                  # Review Focus 5
    assert "<break" not in el.prepare_text("a — b", "quiet", "eleven_v4")

def test_no_delivery_passes_text_verbatim():
    assert el.prepare_text("a — b... c", None, "eleven_v4") == "a — b... c"
```

- [ ] **Step 2: Run to verify FAIL**, **Step 3: implement** (`DELIVERY_TAGS` initial table: `{"coldly": "[coldly]", "whispers": "[whispers]", "whispering": "[whispers]", "shouts": "[shouts]", "quiet": "[quietly]", "slow": "[slow]", "tired": "[tired]", "amused": "[amused]"}`; multilingual path drops the delivery entirely — authored punctuation carries the pacing), **Step 4: run to PASS**, **Step 5: commit** `"feat: elevenlabs per-model text prep (spec decision 5, Task 2)"`.

### Task 3: ElevenLabs synth core

**Files:**
- Modify: `scripts/lib/engines/elevenlabs.py`
- Test: `scripts/tests/test_elevenlabs_synth.py`

**Interfaces:**
- Consumes: Task 1's `ctx`/`Synth` contract, Task 2's `prepare_text`.
- Produces: `make(cast, ctx) -> Synth`. Module-level `transport(url: str, body: dict, headers: dict) -> tuple[int, dict, bytes]` (status, response headers lowercased, body bytes) — tests monkeypatch this; production implementation uses `urllib.request`. `API = "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps?output_format=pcm_24000"`.

Behavior pinned here: `make` raises `EngineError` if `os.environ.get("ELEVENLABS_API_KEY")` is empty (Review Focus 1) or any cast entry lacks a non-empty `voice_id`. Each `synth` call: body = `{"text": prepare_text(...), "model_id": c.get("model") or default from ctx cfg (`audio` → cast index default is read by the migration/recast tasks; here: `c.get("model", "eleven_v4")`), "seed": seed}` plus `pronunciation_dictionary_locators` when `ctx["cfg"]` carries `audio.elevenlabs.pronunciationDictionary` (`{"pronunciation_dictionary_id": id, "version_id": version_id}`), plus stitching ids from Task 4. Response JSON: `audio_base64` → `np.frombuffer(b64decode(...), dtype=np.int16).astype(np.float64) / 32768.0`; `alignment.character_end_times_seconds` drives the cutoff slice: when `visible_text` is given and is a prefix of the prepared text (after the same `rstrip('—-–" ')` as `tts-generate.py:106`), slice at `character_end_times_seconds[len(visible)-1]` plus the 20 ms fade; otherwise fall back to `engines.ratio_slice` (Review Focus 4). On 429: sleep `retry-after` header seconds (default 5·attempt), max 5 attempts, then EngineError. On any other non-200: EngineError with status and first 200 bytes of body; no re-send (Review Focus 2).

- [ ] **Step 1: Write the failing tests** — fake transport returning a canned with-timestamps JSON; assert: (a) request body carries text/model_id/seed/dictionary locators exactly; (b) missing env key → EngineError before any transport call; (c) a transport scripted `[429, 200]` is called exactly twice and succeeds; scripted `[500]` raises after exactly one call; (d) pcm decode: 4 known int16 samples → expected floats; (e) cutoff with matching prefix slices at the canned alignment time; cutoff with non-prefix visible text falls back to ratio length.
- [ ] **Step 2: FAIL run.** **Step 3: implement.** **Step 4: PASS run.** **Step 5: commit** `"feat: elevenlabs synth via REST with-timestamps (spec §engine module, Task 3)"`.

### Task 4: Request stitching bookkeeping

**Files:**
- Modify: `scripts/lib/engines/elevenlabs.py`
- Test: `scripts/tests/test_elevenlabs_stitching.py`

**Interfaces:**
- Produces: `class Stitch` with `load(base) -> Stitch`; `prev_ids(voice_id, i) -> list[str]` (≤3, nearest-first per API: last element closest), `next_ids(voice_id, i) -> list[str]` (≤3, first element closest), `record(i, voice_id, request_id)` which persists to `{base}/audio/segments/requests.json` (`{"<i>": {"voice_id": ..., "request_id": ...}}`) after every record (crash-safe). `synth` reads the `request-id` response header; a missing header skips `record` silently.

- [ ] **Step 1: Failing tests:** fresh sequential renders accumulate ids so segment 4 of a voice sends that voice's segments 1–3 as `previous_request_ids`; a different voice's ids never appear; a re-take of segment 2 (ids for 1 and 3 already on disk) sends both `previous_request_ids=[id1]` and `next_request_ids=[id3]`; `requests.json` containing invalid JSON → `Stitch.load` returns an empty ledger and a render still succeeds (Review Focus 3).
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: PASS.** **Step 5: commit** `"feat: request stitching ledger for seam continuity and mid-sequence retakes (spec §stitching, Task 4)"`.

### Task 5: Orchestrator: per-voice gain and engine-aware trim

**Files:**
- Modify: `scripts/tts-generate.py` (main loop, after the fx block at current lines 112-121)
- Test: `scripts/tests/test_tts_generate_gain.py`

**Interfaces:**
- Consumes: cast entries may carry `gain_db: float` (written by Task 9's calibrate).
- Produces: after fx and before trim: `arr *= 10 ** (c["gain_db"] / 20)` when the key is present. `trim` gains a `pad_s` parameter (default 0.03); the call site uses `pad_s=0.10 if engine == "elevenlabs" else 0.03` (spec §Trim: light safety pass).

- [ ] **Step 1: Failing tests:** a +6.02 dB gain doubles a known array's amplitude; absent `gain_db` leaves it untouched; `trim(arr, sr, pad_s=0.10)` keeps 100 ms of pad around detected speech.
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: full suite PASS.** **Step 5: commit** `"feat: per-voice gain_db and engine-aware trim pad (spec decisions 7, §Trim, Task 5)"`.

### Task 6: QC credit cap and engine gates

**Files:**
- Create: `scripts/lib/qcledger.py`
- Modify: `scripts/pace-qc.py:57-61` and the reroll loop at `:87-93`; `scripts/truncation-qc.py` (gate near line 162 and its reroll)
- Test: `scripts/tests/test_qc_ledger.py`, extend `scripts/tests/test_truncation_qc.py`

**Interfaces:**
- Produces: `qcledger.spend(base: str, est_credits: float, cap: float) -> bool` — accumulates into `{base}/audio/qc-credits.json` (shared by both QC scripts, so the cap is per episode, not per script); returns False without recording when the new total would exceed `cap`. Estimate rule: `0.5 * len(segment_text)` credits per re-render. Cap value: `sc.value(cfg, "audio", "qcRerenderCreditCap", default=1000)`.
- Gates change from `!= "qwen3"` to `not in ("qwen3", "elevenlabs")`; skip message becomes `"(engine has no sampling variance to QC)"`. For elevenlabs episodes, each would-be re-roll first calls `spend`; refused segments stay on disk and are reported. pace-qc proceeds to its free atempo clamp for refused outliers (`pace-qc.py:95-112`); truncation-qc prints `TRUNCATION_QC_CAPPED (<n> segments still hot, cap reached)` and exits 1. Every accepted re-roll prints its estimated credit cost.

- [ ] **Step 1: Failing tests:** ledger accumulates across two `spend` calls and refuses the one that crosses the cap; the file survives between calls; truncation-qc on an `engine: "elevenlabs"` fixture with the cap set to 0 deletes nothing, prints CAPPED, exits 1; pace-qc on a kokoro fixture still skips.
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: full suite PASS.** **Step 5: commit** `"feat: QC auto-re-renders run on elevenlabs under a shared per-episode credit cap (spec decision 11, Task 6)"`.

### Task 7: validate-manifest engine-aware cast checks

**Files:**
- Modify: `scripts/validate-manifest.py` (read its current qwen3 cast checks first; extend in the same style)
- Test: extend `scripts/tests/test_validate_manifest.py`

**Interfaces:**
- Produces: for a manifest with `engine: "elevenlabs"`, every cast entry must carry a non-empty string `voice_id`; `ref`/`ref_text` are NOT required; a present `model` must be a non-empty string. qwen3 checks unchanged.

- [ ] **Step 1: Failing tests:** elevenlabs manifest missing a `voice_id` fails naming the speaker; the same manifest with voice_ids and no refs passes; a qwen3 manifest still requires refs.
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: PASS.** **Step 5: commit** `"feat: validate-manifest knows elevenlabs cast requirements (spec §data flow, Task 7)"`.

### Task 8: Season-2 manifest migration tool

**Files:**
- Create: `scripts/migrate-manifest.py`
- Test: `scripts/tests/test_migrate_manifest.py`

**Interfaces:**
- Consumes: `lib.castindex.load(cfg, root)` (the Canon cast index) and Task 7's validation rules.
- Produces: `migrate-manifest.py <episode> [--dry-run] [--show-root <path>]`. For each speaker in the episode's existing cast block, the new entry is built from the index entry's voice block: `{"voice_id", "direction"}` plus `"model"`, `"fx"`, `"gain_db"` when the index carries them; `engine` becomes `"elevenlabs"`; `segments` (text, seeds, gaps, fx_override, cutoff fields) are byte-identical before and after. A speaker absent from the index aborts with its name and writes nothing. The tool prints every file in `{base}/audio/segments/` it is about to delete and the count, then deletes them (stale by definition — spec §migration); `--dry-run` prints the new cast block and the deletion list and writes nothing.

- [ ] **Step 1: Failing tests** (fixture: a small qwen3 manifest + a cast index with matching seats): segments compare equal pre/post; engine flips; ref/ref_text absent from new entries; unknown speaker aborts leaving the manifest untouched; `--dry-run` leaves manifest and WAVs untouched.
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: PASS.** **Step 5: commit** `"feat: season-2 manifest migration tool, no gate replay (spec decision 12, Task 8)"`.

### Task 9: Setup script: verify / dictionary / calibrate / recast

**Files:**
- Create: `scripts/elevenlabs-setup.py`; `/Users/ryanperkowski/GitHub/DeadLight2/Canon/recast-2026-12-12.json` (the 19-seat mapping transcribed from `~/tts-bakeoff/CASTING.md`: `{seat: {"name", "voice_id", "model"?}}`, the-mute carrying `"model": "eleven_multilingual_v2"`); `/Users/ryanperkowski/GitHub/DeadLight2/Canon/pronunciation.json` (draft alias rules for Ilvaren, Veleth, Elyth, Delrey, Vrask, Opha — flagged DRAFT for Ryan's review, phoneme entries can replace aliases later)
- Test: `scripts/tests/test_elevenlabs_setup.py` (fake transport; cast-rewrite on a fixture index)

**Interfaces:**
- Consumes: Task 3's `transport` seam (shared via `lib.engines.elevenlabs`).
- Produces: subcommands —
  - `verify`: GET `/v1/user/subscription`, print tier, credit remaining, `voice_slots_used` (run before and after the first paid call to confirm library voices cost no slots — spec constraint).
  - `dictionary --rules Canon/pronunciation.json`: POST `/v1/pronunciation-dictionaries/add-from-rules`; print the returned `{id, version_id}` and write them to `showrunner.json` under `audio.elevenlabs.pronunciationDictionary`.
  - `calibrate [--text "<sentence>"]`: for each cast-index seat with a `voice_id`, render one sample (default text: the 160-char calibration sentence fixed here: `"The manifest said forty-four souls, and the manifest was correct when it was set. What the lane took after that, nobody wrote down, and nobody read it back."`), apply the seat's fx chain first when it has one (spec: measured through fx), measure integrated LUFS via `ffmpeg -af loudnorm=print_format=summary`, write `gain_db = round(target - measured, 1)` into the index entry's voice block, target = `sc.value(cfg, "audio", "voiceDesignLoudnessI")`. Refuses to re-render a seat whose voice block already has `gain_db` unless `--force` (one calibration spend, ~1,500 credits total, no accidental repeats).
  - `recast --mapping Canon/recast-2026-12-12.json`: rewrite each index voice block to `{"voice_id", "model"?, "direction", "fx"?, "gain_db"?, "status": "LOCKED"}` — dropping `ref`, `ref_text`, `speed`, `temperature` (spec setup step 5; `status` stays LOCKED so cast-audit's check at `scripts/cast-audit.py:241` stays green); a mapping entry may carry a `"direction"` override, and the filing-clerk entry does — its rewritten calm-male direction line (spec decision 9), drafted in the mapping file and flagged for Ryan's review; prints a per-seat before/after summary; `--dry-run` supported.
- [ ] **Step 1: Failing tests:** `recast` on a fixture index drops the four retired keys, keeps direction and fx, sets voice_id/model from the mapping, keeps status LOCKED; `calibrate` with a fake transport + tiny fixture WAV writes a plausible gain_db and refuses a second run without `--force`; `dictionary` posts the rules file body verbatim.
- [ ] **Step 2: FAIL.** **Step 3: implement.** **Step 4: PASS.** **Step 5: commit** `"feat: elevenlabs setup — verify, pronunciation dictionary, loudness calibrate, recast (spec §setup, Task 9)"` (the two Canon JSON files are committed in the DeadLight2 repo with message `"canon: elevenlabs recast mapping and draft pronunciation rules (ruled 2026-12-12)"`).

### Task 10: Upstream manifest prompt emits elevenlabs cast blocks

**Files:**
- Modify: `/Users/ryanperkowski/GitHub/DeadLight2/prompts/tts-script.md` (the agent prompt that assembles each new episode's tts-script.json; today it copies `ref`/`ref_text` from the cast index)
- Test: extend `scripts/tests/test_validate_manifest.py` with one fixture built the way the updated prompt instructs, asserting it passes Task 7's elevenlabs validation

**Interfaces:**
- Consumes: Task 7's validation rules (they define what a correct manifest looks like); Task 9's recast index shape.

- [ ] **Step 1: Read the current prompt's cast-block instructions**, then rewrite them: new manifests carry `engine: "elevenlabs"` and per-speaker `{voice_id, model?, direction, fx?, gain_db?}` copied from the index voice block; `ref`/`ref_text` instructions removed.
- [ ] **Step 2: Add the fixture test; run** `cd scripts && python -m pytest tests/test_validate_manifest.py -v` → PASS.
- [ ] **Step 3: Commit** the prompt in DeadLight2 — `"prompts: tts-script casts from elevenlabs voice blocks (spec §data flow, Task 10)"` — and the test in Showrunner — `"test: manifest shape the updated tts-script prompt produces (Task 10)"`.

---

## Not in this plan

- The dialogue-personality gate (separate project; own brainstorm/spec/plan).
- The same-speaker merge optimization (spec leaves it as possible follow-up; the split-at-timestamp correctness bar is high — do not attempt here).
- Running the actual season-2 migration/re-render (operational steps after merge, gated on s02e03's audio gate closing and the season-2 sweep).
- The worker/console: no code change needed — `ELEVENLABS_API_KEY` is an operator-supplied launch-environment variable, and the console already renders tts-generate script lines.
