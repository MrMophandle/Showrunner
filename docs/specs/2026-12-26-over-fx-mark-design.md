# The `over` mark: a per-line fx preset named in the script — design

**Date:** 2026-12-26. **Status:** approved by Ryan on 2026-12-26. **Size:** a small change (prompt law + one config key + one regex + one legend on the editor page), so this document is the whole design and there is no builder check. Amended 2026-12-26 with §5.6 at Ryan's request.

## 1 · Intent

Ryan edits scripts by hand after the writers are done. Since 2026-09-09 the script has carried a bracket mark for attribution: a paragraph that begins `[OPHA]` gives its quoted words to Opha's voice (the law is `## Script dialogue attribution` in the show's `Canon/pipeline-artifacts.md`). What the mark cannot say is **how** the line is heard. A character speaking over the ship's comms should sound like it, and today the only way to get that is for the tts-script agent to infer it from the surrounding prose.

This design adds one word to the mark. `[OPHA over COMMS] "Yes, it's grown."` keeps Opha's voice and runs that line through a named filter preset.

## 2 · Goals, non-goals, anti-goals

- **Goal:** the showrunner types `[NAME over PRESET]` and the rendered line carries the preset's filter, with no other change to his workflow.
- **Goal:** a preset is defined once, by name, in the show's config, and the script never carries a filter string.
- **Goal:** the script editor shows, at the top, a quick reference of the marks with the show's real cast tags and the real preset names, so the showrunner never has to remember or look them up (Ryan, 2026-12-26).
- **Non-goal:** validating the mark before synthesis. Ryan chose the prompt-only build (§4) knowing a typo surfaces late; a validator is §4's approach B, deferred.
- **Non-goal:** teaching the writer agents the mark. Ryan's words on 2026-12-26: "I'm less concerned about the writers using it. I wanted it for myself when I'm manually editing the script."
- **Anti-goal:** a bracket mark reaching spoken text. The listener must never hear "Opha over comms".

## 3 · Constraints

- The mark family stays in square brackets, and no mark is ever spoken (`scripts/validate-manifest.py`'s leak check is the guarantee).
- No show's name in `engine/`, `scripts/`, `render/`, `tools/`, `console/`; fixtures and the template prompt use Harbor Lights (Vale, the Warden, Pim, Maeve, Harbor).
- The engine is not changed beyond registering one config key. The console gains one read-only route and one block on the editor page. Agent steps are never cached, so a changed preset is picked up on the next tts-script run without any invalidation work.

## 4 · Approaches

- **A — prompt only (chosen).** The attribution law and the tts-script prompt learn the mark; the agent writes the preset's filter chain into the segment's existing `fx_override`. Cheapest; nothing mechanical checks the preset name or the chain before synthesis. Ryan picked it on 2026-12-26 as "the most natural for me".
- **B — the manifest names the preset.** The agent writes `fx_preset: "COMMS"`; `validate-manifest.py` fails an unknown name before the casting gate; `tts-generate.py` resolves the name and applies the chain after the character's own fx. The controller's recommendation; not chosen. Deferred, and the config key in §5.2 is shaped so B can read it later without moving it.
- **C — a parsed sidecar.** A script step extracts every mark deterministically and the validator cross-checks the manifest against it. Strongest guard, largest build, fuzzy paragraph-to-segment matching. Not chosen.

**What A leaves unpaid:** a misspelled preset is a hard error the agent reports at the manifest step (§5.3), after script-gate approval, so the fix is a hand edit plus a return across the casting gate. A mangled filter chain fails `tts-generate` at ffmpeg. Both are accepted.

## 5 · The design, as decided

### 5.1 The mark

- Grammar: `[NAME over PRESET]`, where `NAME` is a cast tag exactly as today and `PRESET` is a key of the preset table (§5.2). `over` is lowercase; `NAME` and `PRESET` are written in caps by convention, and the prompt matches them case-insensitively.
- Scope: the quoted words of that paragraph only. Unquoted words in the paragraph stay the narrator's and take no preset. The next paragraph, tagged or not, is clean; nothing persists.
- Worked example (Ryan's, 2026-12-26):

  ```
  [OPHA over COMMS] The comms suddenly came to life, and Opha's voice from the DeadLight came through it clear and small. "It's a small, steady unease, since we closed on the wreck, and it hasn't let up at all. I wanted it logged before I forgot how it started."
  ```

  Two segments, in order. The narrator reads "The comms suddenly came to life … clear and small." with no fx_override. Opha reads the quoted sentences with fx_override set to the COMMS chain. The mark is stripped from both.
- `[NAME]` without `over` behaves exactly as before.
- Attribution without "said X" is unchanged by this design and already works: a tagged paragraph whose quotes have no prose attribution gives its quotes to the tag's speaker and writes no narrator segment.

### 5.2 Where presets live

`showrunner.json` → `audio.fxPresets`: an object mapping a preset name to an ffmpeg `-af` filter chain. Registered in `engine/src/show-config.ts`'s row table with `requiredBy: "none"`, default `{}`, `readBy` the tts-script prompt through `{{show.audio.fxPresets}}` (`engine/src/prompt-template.ts`'s `renderValue` renders an object as indented JSON). The default must be filled in at config load so a show without the key still renders `{}` into the prompt rather than failing on a null hole.

Initial table for Dead Light, ruled by Ryan on 2026-12-26 ("include ALL of those"), every chain a seed to tune by ear. A preset is a channel or a room — how a line reaches the listener. A character's own treatment (Remo's and Vrask's translator chains) stays in the cast entry and the preset stacks on top of it (§5.3), so translator chains are never presets.

```json
"fxPresets": {
  "COMMS":    "highpass=f=400,lowpass=f=3000",
  "SUIT":     "highpass=f=500,lowpass=f=2600,acompressor=threshold=-18dB:ratio=6,volume=3dB",
  "PA":       "highpass=f=180,aecho=0.7:0.4:14|21:0.22|0.13",
  "BULKHEAD": "lowpass=f=900,volume=-4dB",
  "HALL":     "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000",
  "LOG":      "highpass=f=300,lowpass=f=4000,acrusher=bits=10:mix=0.3",
  "BREAKING": "highpass=f=500,lowpass=f=2500,tremolo=f=9:d=0.5"
}
```

| Preset | What it is in the show |
|---|---|
| COMMS | ship-to-ship or dock link; the "Guild comms band" the voice registry records for ep07's bulletin voice |
| SUIT | helmet radio, tighter and compressed like a voice-activated mic |
| PA | the ship's own speakers — Cricket's existing chain, for a human voice where Cricket usually is |
| BULKHEAD | heard through a hatch or a wall, muffled |
| HALL | a big empty volume — a Vanished interior, a hold |
| LOG | a played-back recording, slightly degraded |
| BREAKING | a failing link, chopped and dropping out |

The legend (§5.6) lists every preset in the table in this order, so all seven appear on the editor page from the first run. The template show (`tools/templates/`) ships the same seven chains under the same names, since none of them names the show.

### 5.3 What the tts-script prompt does with it

Added to the AUTHORING MARKS section, in the show's `prompts/tts-script.md` (Dead Light names) and in `tools/templates/prompts/tts-script.md` (Harbor Lights names), both saying the same thing:

- A `[NAME over PRESET]` paragraph gives its quotes to `NAME` as before.
- Each of those quote segments gets `fx_override` = the speaker's own cast `fx` chain, if the voice block carries a non-empty one, then a comma, then the preset's chain; or the preset's chain alone when the speaker has no fx. Order matters: the character's treatment first, the room or channel second, so a translator voice over comms still sounds like a translator. The chains come verbatim from `Canon/cast.json` and from the preset table rendered into the prompt; the agent never composes a filter.
- The rendered preset table is `{{show.audio.fxPresets}}`. A preset named in the script and absent from the table is a HARD ERROR: stop, report the paragraph and the name, never guess a chain and never drop the mark silently. An empty table makes every `over` mark a hard error.
- The whole mark, `over` and preset included, is stripped from `text` like every other mark.

### 5.4 The leak check

`scripts/validate-manifest.py`'s regex for a mark leaked into spoken text matches only all-caps tokens, so `[OPHA over COMMS]` would pass it today. Widen it to any bracket token that opens with a capital letter, `\[[A-Z][^\]]*\]`, with a Harbor Lights test in `scripts/tests/test_validate_manifest.py` for `[VALE over COMMS]` leaking. The validator does not learn the preset table (that is approach B).

### 5.5 The attribution law

`## Script dialogue attribution` in the show's `Canon/pipeline-artifacts.md` gains a short subsection "Channel and room presets — `[NAME over PRESET]`" stating §5.1 and pointing at `audio.fxPresets`, dated 2026-12-26. The show-side files (`prompts/tts-script.md`, `Canon/pipeline-artifacts.md`, `showrunner.json`) are a Dead Light commit; the engine-side files (template prompt, show-config row, validator regex and test, this spec) are a Showrunner pull request.

### 5.6 The quick reference on the editor page

**What the showrunner sees.** On the script editor (`console/src/pages/Edit.tsx`), under the header and above the text box, a compact block headed "Marks" with three parts, each one line that wraps:

```
Marks   [TRENT] "…"   [SARN over COMMS] "…"   [BEAT]   [PAUSE 2.0]  (pause 0.2–3.5 s)
Speakers   [NARRATOR is untagged]  [SARN]  [SABLE]  [TRENT]  [OPHA]  [CRICKET]  [REMO]  [MUTE]  [ILVAREN]  [CORLIN ASHE] …
Presets   COMMS
```

- The two example speaker tags are real: the first two names of the show's main cast after the narrator, so the examples read as the show's own. The preset in the example is the first preset in the table; with an empty table the second example is omitted and the Presets line reads "none defined — add one to audio.fxPresets in showrunner.json".
- Speakers are every cast entry that speaks and carries a voice with a `voice_id`, main cast first in config order, then the rest alphabetically. A tag is the entry's display name in caps, which is what the attribution law and the tts-script agent match on. The narrator's reminder is the first item because "untagged means narrator" is the rule most often forgotten.
- Each preset shows its name; its filter chain is in the `title` tooltip so the line stays short.
- The block appears only when the edited file's show-relative path ends in `script.md`. The outline, the image sheet and the canon ledger carry no marks and get no block.
- The block is a `<details open>` so it can be folded; it never scrolls with the text box.

**Where the data comes from.** One new read-only route, `GET /api/shows/:show/script-marks`, answering `ScriptMarks` (new in `console/shared/types.ts`): `{ speakers: { tag: string; name: string; main: boolean }[]; presets: { name: string; chain: string }[]; pauseRange: [number, number] }`. The server builds it from the cast index through the engine's `engine/src/cast.ts` helpers, from `audio.mainCast`, `audio.fxPresets` and `audio.authoredPauseRangeSeconds` in the show config. A show whose cast index cannot be read answers `speakers: []`, and the page then shows only the marks and presets lines; the editor must never fail to open because the legend did.

**Where the rendering logic lives.** The lines are composed by a pure helper in `console/src/projections.ts`, `scriptMarkLegend(marks: ScriptMarks): { examples: string[]; speakers: string[]; presets: { label: string; title: string }[]; pauseLine: string }`, unit-tested on Harbor Lights fixtures (Vale, the Warden, Pim, Maeve); the component only lays them out. One client test renders the editor on a `script.md` path with the route mocked and asserts the block is present with a Harbor Lights tag, and a second renders it on `outline.md` and asserts the block is absent.

## 6 · Left to the builder

- Exact wording of the prompt paragraphs, within §5.3's rules.
- How `show-config.ts` fills the `{}` default (follow the row table's existing pattern for defaulted keys).
- The Dead Light commit's branch: Ryan's call at the time, since the show checkout is on an episode branch.
- The legend's CSS: follow the editor's existing `editor-head` and `quiet` styles; no new colour.
