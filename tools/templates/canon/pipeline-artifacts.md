# Pipeline Artifacts & Folder Convention

> The canonical reference for **what artifacts the pipeline produces and where they live.** Every episode's files land in these locations identically. The pipeline steps write to these paths by contract. It is a house default stating the engine's own facts: edit the names if your config renames the directories, but the shape is the engine's.

## Artifact catalog

Each pipeline step's output is a named artifact with a fixed home. `<ep>` below is the episode id.

| Stage | Artifact | Home | In git? |
|---|---|---|---|
| beats | `locked-beats.md` | `Episodes/<ep>/` | ✅ source |
| outline | `outline.md` | `Episodes/<ep>/` | ✅ source |
| script | `script.md` (+ archived `-vN` on rewrite) | `Episodes/<ep>/` | ✅ source |
| canon-update | ledger/sheet edits + the gate diff | `Canon/` | ✅ source |
| TTS manifest | `tts-script.json` | `Production/<ep>/` | ✅ (small) |
| audio | `segments/`, `manifest.json`, the episode mix | `Production/<ep>/audio/` | ⛔ regenerable |
| images | `prompts.json` + `IMAGE-SHEET.md` + `*.png` | `Production/<ep>/images/` | prompts ✅, sheet ✅, PNGs ⛔ |
| casting registry | `<ep>-<shot-id>.png` per subject | `Canon/characters/<Name>/` or `Canon/locations/<Name>/` (the pile follows the reference, not the kind) | ✅ (grows each episode) |
| video | `timeline.json`, `episode.mp4` | `Production/<ep>/video/` | timeline ✅, mp4 ⛔ |
| publish | `upload.md`, `captions.srt` | `Production/<ep>/publish/` | ✅ |
| final | the finished episode, named by `output.finalFilename` | **NAS**, at `output.nasRoot` | ⛔ (backed-up storage) |
| setup | the bible interview's event log and answers | `Production/setup/<file-key>/` | ✅ (the interview's record) |

## Folder convention — three homes, one rule each

- **`Episodes/<ep>/`** — human-authored **narrative** of record (beats → outline → script). Small, versioned. Retired episodes live under `Episodes/_retired/<ep>/`.
- **`Production/<ep>/`** — **generated** assets. Manifests and irreplaceable references committed; binaries gitignored and regenerable. Research scratch (bake-offs, experiments, fixtures) is quarantined under `Production/_archive/`, never mixed with episode output.
- **`Canon/`** — **cross-episode** truth (the ledger, the timeline, the entity sheets, the laws — style guide, voice registry, visual style, story craft). Updated only by the canon-update step through its gate.
- **The NAS**, at `output.nasRoot` — **finished episodes only**, named by `output.finalFilename`.

## Script dialogue attribution

`script.md` is prose, not a play — the narrator is the show and must never be
demoted to stage directions. But the tts-script step has to decide a `speaker`
for every segment, and inferring that from prose is where it guesses wrong. So
dialogue carries an explicit tag and narration carries none:

```
[VALE] "It's cold," she said. "It stays cold. That's all I ever got out of it."

[MAEVE] "Right," said Maeve.

She took the bundle two-handed, the way a person takes a thing she has agreed
to be responsible for, and she did not open it.
```

**The whole rule, both directions:**
- A paragraph containing dialogue is prefixed `[NAME]` in caps — the speaker of
  the QUOTED text in that paragraph.
- **Anything untagged is the narrator.** No narrator tags, ever; that would be
  most of the script.
- One speaker per tagged paragraph. A second speaker starts a new paragraph —
  which is ordinary prose practice anyway.
- Unquoted words inside a tagged paragraph (`she said`, and any action beat)
  stay the narrator's. The tag answers "who is speaking the quotes," nothing
  more.
- Names come from `voice-registry.md`, so a tag that does not match a cast
  entry is a defect the manifest stage should refuse rather than guess at.

### Author-designed pauses — `[BEAT]` and `[PAUSE n]`

The same bracket family, and the same rule that neither is ever spoken:

```
She laid her hand over the glass. [BEAT] She turned it on.

At the top she wrote the name, and underlined it. [PAUSE 2.0]
```

`[BEAT]` is 0.8 s; `[PAUSE n]` is exactly n. Both force a segment split at that
point and set `gap_before` on what follows. Between paragraphs the mark
REPLACES the paragraph gap instead of adding to it. The permitted range is
`audio.authoredPauseRangeSeconds` in the config — see `voice-registry.md` for
why both ends are bounded. The manifest stage honours an authored pause exactly
and still owns every gap the author left unmarked.

**Why it is worth the keystrokes:** the writer no longer has to solve
attribution in prose while drafting, and the manifest stage stops inferring.
The prose is unchanged in voice — the tags sit outside the sentences and strip
cleanly.

### Channel and room presets — `[NAME over PRESET]`

The same bracket family again, for a line that reaches the listener through
something — a comms link, a hall, a wall:

```
[VALE over COMMS] "The tide is turning."
```

**The whole rule:**
- `[NAME over PRESET]` gives the paragraph's QUOTED words to `NAME` exactly as
  `[NAME]` does, and plays them through the preset `PRESET`. `[NAME]` without
  `over` is unchanged.
- It governs only the quoted words of its own paragraph. Unquoted words in
  that paragraph stay the narrator's and take no preset. Nothing persists: the
  next paragraph, tagged or not, is clean.
- `over`, the name and the preset are all matched without regard to case.
  Names and presets are written in caps by convention.
- The chains stack in one order: the speaker's own cast `fx` chain first, then
  the preset's. A treated voice keeps its treatment — a translator voice over
  comms still sounds like a translator. A speaker with no `fx` gets the
  preset's chain alone.
- The presets live in `audio.fxPresets` in `showrunner.json`, a table from a
  preset name to an ffmpeg filter chain. A preset is a channel or a room; a
  character's own treatment belongs in the cast entry, never in this table.
- The sibling table `audio.fxPresetNotes` holds one plain sentence per preset,
  which the script editor's legend shows when the mouse rests on the preset's
  name; the tts-script agent never reads it. A note that is not a plain
  sentence is dropped with a warning in the editor's legend and the worker log,
  never a refusal.
- A preset the table does not know is a hard error at the manifest step: the
  stage stops and names the paragraph and the preset, and never guesses a chain
  or drops the mark. An empty table makes every `over` mark that error.
- The script editor's "Marks" legend lists the table, so the names in use are
  on the page where the script is written.

The whole mark, `over` and preset included, is stripped from the spoken text
like every other mark.

## Storage policy

- **NEVER Git LFS.** A finished episode is hundreds of megabytes; git never holds it. `finalize-video.py` copies the final to the NAS, at `output.nasRoot` under the mount `output.nasMount`, named by `output.finalFilename` — that copy is where a finished episode lives, and the repository carries neither it nor a link to it. Browse the finals on the NAS. If you want a path inside the checkout that reaches them, make it yourself and gitignore it; no step creates one.
- **Binaries are gitignored and regenerable** (audio segments and the mix, image PNGs, the video MP4). Delete one and the pipeline re-creates it deterministically (pinned per-segment seeds; pinned image seeds).
- **Guest-reference WAVs ARE committed** — voice design is non-deterministic, so a guest voice cannot be regenerated identically; the WAV is the source of truth.
- Manifests (`tts-script.json`, `images/prompts.json`), the timeline, and publish kits are small and committed.
