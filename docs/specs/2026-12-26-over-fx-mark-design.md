# The `over` mark: a per-line fx preset named in the script — design

**Date:** 2026-12-26. **Status:** approved by Ryan on 2026-12-26. **Size:** a small change (prompt law + one config key + one regex + one legend on the editor page), so this document is the whole design and there is no builder check. Amended 2026-12-26 with §5.6 (the editor legend) and §5.7 (the script-gate check) at Ryan's request.

## 1 · Intent

Ryan edits scripts by hand after the writers are done. Since 2026-09-09 the script has carried a bracket mark for attribution: a paragraph that begins `[OPHA]` gives its quoted words to Opha's voice (the law is `## Script dialogue attribution` in the show's `Canon/pipeline-artifacts.md`). What the mark cannot say is **how** the line is heard. A character speaking over the ship's comms should sound like it, and today the only way to get that is for the tts-script agent to infer it from the surrounding prose.

This design adds one word to the mark. `[OPHA over COMMS] "Yes, it's grown."` keeps Opha's voice and runs that line through a named filter preset.

## 2 · Goals, non-goals, anti-goals

- **Goal:** the showrunner types `[NAME over PRESET]` and the rendered line carries the preset's filter, with no other change to his workflow.
- **Goal:** a preset is defined once, by name, in the show's config, and the script never carries a filter string.
- **Goal:** a bracket tag naming a speaker the cast does not know, typed by hand, is a question at the script gate — "add this character, or was it a typo?" — and never a failed run (Ryan, 2026-12-26). A preset the table does not know is the same kind of line, without the add button.
- **Goal:** the script editor shows, at the top, a quick reference of the marks with the show's real cast tags and the real preset names, so the showrunner never has to remember or look them up (Ryan, 2026-12-26).
- **Non-goal:** validating the mark mechanically at synthesis. Ryan chose the prompt-only build (§4); the manifest step's hard error stays the backstop. §5.7 asks the question earlier, at the script gate, where the fix is a keystroke.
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

- Grammar: `[NAME over PRESET]`, where `NAME` is a cast tag exactly as today and `PRESET` is a key of the preset table (§5.2). `NAME` and `PRESET` are written in caps and `over` in lowercase by convention; all three are matched without regard to case (ruling R-06 of the 2026-12-26 fix wave — the gate check and the prompt agree).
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

**A sibling table holds the descriptions: `audio.fxPresetNotes`** (ruled by Ryan 2026-12-26, later: "sibling table is fine"). An object mapping a preset name to one plain sentence of what the preset is in the show — the right-hand column of the table above, for Dead Light. Optional, default `{}`, each value a non-empty string. **Unlike `fxPresets`, a bad value is not refused** (ruled by Ryan 2026-12-27, on the whole-branch reviewer's question): the loader drops that one note, or the whole table when it is not an object, and records a warning naming the key — `showrunner.json: audio.fxPresetNotes.<NAME> was ignored: it must be a non-empty string (one sentence describing the preset)`, or `showrunner.json: audio.fxPresetNotes was ignored: it must be an object of preset name → one-sentence description` — because nothing but a tooltip reads the table and a tooltip must never stop a run. The warnings live in **`ShowConfig.warnings: string[]`**, new: the notes the loader took without refusing the file, `[]` when there are none, materialised by `loadShowConfig` and optional on the type because a hand-built config never passed through the loader. The console worker writes each warning to the run's worker log when a run starts, and the editor's legend shows them (§5.6). Registered in the row table with `requiredBy: "none"`. **Only the editor's legend reads the notes** (§5.6, the hover on each preset name): the tts-script prompt still renders `{{show.audio.fxPresets}}` alone, so the agent's contract is unchanged. A preset with no note hovers its filter chain only. The alternative — each preset as `{ chain, about }` — was set aside because the loader, the prompt's rule, the template show and the canon subsection would all change for a tooltip. The template show ships a note for each of its seven presets; Dead Light's notes are a show-side edit after the branch merges.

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
Speakers   untagged = narrator   [SARN]  [SABLE]  [TRENT]   any voiced cast name, in caps
Presets   COMMS  SUIT  PA  BULKHEAD  HALL  LOG  BREAKING
```

(Until 2026-12-26 later, the Speakers row listed every voiced speaker; Ryan: "I don't need a list of all the characters...just 2 or 3 examples." The row now shows three.)

- The two example speaker tags are real: the first two names of the show's main cast after the narrator, so the examples read as the show's own. The preset in the example is the first preset in the table; with an empty table the second example is omitted and the Presets line reads "none defined — add one to audio.fxPresets in showrunner.json".
- The route still answers every cast entry that speaks and carries a LOCKED voice, main cast first in config order, then the rest by tag; **the Speakers row shows at most three of them** — the first three of that list — followed by the quiet words "any voiced cast name, in caps", because the rule matters more than the roster. A tag is the entry's display name in caps, which is what the attribution law and the tts-script agent match on. The narrator's reminder is the first item because "untagged means narrator" is the rule most often forgotten.
- Each preset shows its name; the hover carries its note from `audio.fxPresetNotes` (§5.2) on the first line and its filter chain on the second, or the chain alone when the show has no note for it.
- **Every item in the block has a hover (`title`)** that says what the mark does (ruled by Ryan 2026-12-26, later: "hover over [BEAT] and it says how long the [BEAT] pause lasts...hover over COMMS and get a description of the preset"). The texts, with `Vale` standing for the example's speaker and the numbers taken from the show's pause range:
  - `[VALE] "…"` — `the quoted words in Vale's voice; unquoted words stay the narrator's`
  - `[VALE over COMMS] "…"` — `Vale's voice through the COMMS preset, quoted words only; nothing carries to the next paragraph`
  - `[BEAT]` — `a 0.8 s pause; the segment splits here` (0.8 s is the attribution law's number, the same in the template canon and in Dead Light's; a show that ever changes it needs a config key, not planned)
  - `[PAUSE 2.0]` — `a pause of exactly n seconds, 0.2 to 3.5; the segment splits here`
  - `untagged = narrator` — `a paragraph with no tag is read in the narrator's voice`
  - a speaker tag — the entry's display name (`The Warden`)
  - a preset — the note, a line break, the chain; or the chain alone
  - With no speakers at all the examples use `NAME` and the hover says `the speaker` in place of the name.
- The block appears only when the edited file's show-relative path ends in `script.md`. The outline, the image sheet and the canon ledger carry no marks and get no block.
- The block is a `<details open>` so it can be folded; it never scrolls with the text box.

**Where the data comes from.** One new read-only route, `GET /api/shows/:show/script-marks`, answering `ScriptMarks` (new in `console/shared/types.ts`): `{ speakers: { tag: string; name: string; main: boolean }[]; presets: { name: string; chain: string; about?: string }[]; pauseRange: [number, number]; notices: string[] }`. The server builds it from the cast index through the engine's `engine/src/cast.ts` helpers, from `audio.mainCast`, `audio.fxPresets`, `audio.fxPresetNotes` (`about`, present only for a preset that has a note) and `audio.authoredPauseRangeSeconds` in the show config. A show whose cast index cannot be read answers `speakers: []`, and the page then shows only the marks and presets lines; the editor must never fail to open because the legend did.

**The config is read from `showrunner.json` on every request** (ruled by Ryan 2026-12-26, later: "re-read the table on each request"). The console loads the show config once at startup for everything else it does; this route and the script-gate check (§5.7) call the engine's `loadShowConfig` again per request, so a preset added to `audio.fxPresets` reaches the legend on the next page load and the check on its next refetch, with no console restart. A file that fails to load (mid-edit, not JSON, refused by the loader) falls back to the config loaded at startup, never to an error, **and says so** (ruled by Ryan 2026-12-27): the response's `notices` carries one sentence, `showrunner.json did not load, so this is the table from startup: <the loader's message>`, followed by the startup config's own `warnings` (§5.2), since the startup table is the one being shown. When the file loads, `notices` carries that load's `warnings`, such as a dropped `fxPresetNotes` note. `notices` is `[]` when there is nothing to say, and the page draws nothing for it; otherwise the editor shows each sentence as a quiet line under the legend's three rows. Before this ruling the fallback was silent, and a preset the showrunner had just added read as "not in audio.fxPresets" with no hint that the file had been refused.

**Where the rendering logic lives.** The lines are composed by a pure helper in `console/src/projections.ts`, `scriptMarkLegend(marks: ScriptMarks): { examples: { text: string; title: string }[]; narrator: { text: string; title: string }; speakers: { text: string; title: string }[]; speakersNote: string; presets: { label: string; title: string }[]; pauseLine: string; noPresetsLine: string }`, every `title` being the hover text above, `speakers` at most three, unit-tested on Harbor Lights fixtures (Vale, the Warden, Pim, Maeve); the component only lays them out. One client test renders the editor on a `script.md` path with the route mocked and asserts the block is present with a Harbor Lights tag, and a second renders it on `outline.md` and asserts the block is absent.

### 5.7 The script-gate check: "add this character, or was it a typo?"

**Why here.** A speaker typed as `[JOHNNY]` while editing is today a hard error at the manifest step, after approval and after the commit (the cast guard `refs-ready` reads only the outline's `## Cast`). Ryan's expectation (2026-12-26): "I expect it to not fail, and to mark 'Johnny' as a voice that will need to be cast." Of the three places to ask — the open script gate, the stopped run after the guard, a new engine gate — Ryan chose the script gate (option 1): the script is still his to edit, the question is answered before approval, and nothing in the engine changes.

**What the showrunner sees** on the Gate page when the open gate is `script-gate`, under the artifact and above the notes box, one row per name (one row per tag for speakers, one per preset for presets, however many paragraphs carry it; changed 2026-12-28, see "One row per name" below):

```
The script names [JOHNNY], who is not in the cast.
   [ Add Johnny to this episode's cast ]   [ It's a typo — open the editor ]

The script names preset BOMMS, which is not in audio.fxPresets.
   Presets: COMMS, SUIT, PA, BULKHEAD, HALL, LOG, BREAKING          [ Open the editor ]

The script names [HARBOR], who is in the cast but has no LOCKED voice.
   The casting stop will ask for the voice.
   [ Add Harbor as a speaker in this episode's cast ]   [ It's a typo — open the editor ]

The script names [GROTHER] in 14 paragraphs, and [GROTHER] is not in the cast.
   The cast index has Ernie Grother: tag the full name, [ERNIE GROTHER].
   [ It's a typo — open the editor ]
```

- **A speaker finding** is a `[TAG]` or `[TAG over PRESET]` whose TAG is not a **ready speaker**: the cast index resolves it (`castKey`) to an entry that speaks and whose voice is LOCKED (`voiceReady`, the legend's own eligibility rule in §5.6). The finding carries `why`, one of two reasons, because the sentence and the button differ: `"no-entry"`, the index resolves nothing (`[JOHNNY]`), and `name` is the tag in title case; `"no-voice"`, the index resolves an entry that does not speak, has no voice, has a `null` voice, or has a voice that is not LOCKED (`[HARBOR]` for a place, `[MAEVE]` for a candidate voice), and `name` is the entry's own display name (`The Warden`, not `Warden`), so what "Add" writes is the name the index knows. Ruled by Ryan 2026-12-26 (later, "yes flag it"): before that ruling a tag resolving to any entry passed, and `[HARROW]` on Dead Light failed the run at tts-script after the approval. Either reason is silenced when the outline's `## Cast` already lists the character **tagged `speaks`**: the outline line and the tag slug the same (`slugName`), or both resolve through `castKey` to the same index entry (`- Pim (recurring, speaks)` silences `[DOCK HAND PIM]` when the index files Dock Hand Pim under `pim`): the cast guard then stops for the voice and the Casting page lists it, which is the designed route. An outline line without `speaks` (`- Harbor (location)`) does not silence it, because the cast guard demands no voice for that line and the run would still fail at tts-script.
- **A preset finding** is an `over` mark whose PRESET is not a key of `audio.fxPresets`, compared without regard to case. The line names every preset in the table.
- `[BEAT]` and `[PAUSE n]` are never findings. An `over` with nothing after it (`[VALE over]`, `[VALE over ]`) is a preset finding with an empty preset — "The script's over mark on [VALE] names no preset." — never a speaker finding (fix wave F4). A paragraph that does not open with `[` carries no mark, whatever brackets its first line holds.
- When the cast index cannot be read (absent, not JSON, or carrying a malformed entry) the check answers **no findings at all** — not "knows nobody" (ruling R-05): the cast guard stops on the bad index anyway, and a list of every tag with an Add button would be worse than silence.
- **One row per name, not per paragraph** (2026-12-28, after s02e05's script gate showed fourteen rows and a confirm saying "14 speakers or presets" for one man tagged `[GROTHER]` in fourteen paragraphs). The route still answers one finding per tagged paragraph, because the `line` is what the editor link and the tests use; the Gate page groups them with the pure `standingFindings(findings)` in `console/src/projections.ts`: speaker findings group by `tag` without regard to case, preset findings by `preset` without regard to case, except that a finding with an empty preset groups by its `tag`; rows keep the order of first appearance, and each row carries the number of findings in its group as `paragraphs`. A row whose `paragraphs` is 1 reads exactly as before. A row whose `paragraphs` is greater than 1 reads, by kind: `The script names [GROTHER] in 14 paragraphs, and [GROTHER] is not in the cast.`; `The script names [HARBOR] in 3 paragraphs, and [HARBOR] is in the cast but has no LOCKED voice.`; `The script names preset BOMMS in 2 paragraphs, and BOMMS is not in audio.fxPresets.`; `The script's over marks on [VALE] name no preset, in 2 paragraphs.` The buttons and links are those of the row's kind, once. **The confirm's N is the number of rows**, so the sentence counts names and not paragraphs.
- **A tag that is part of a name** (Ryan's ruling 2026-12-28, "name the match in the finding" over "resolve it when exactly one entry ends in that word"): the lookup stays strict, a tag must be the entry's full name, and the tts-script prompt, the legend and the check keep one rule. A `"no-entry"` finding carries `suggest`, the `name` of the one index entry whose `slugName(name)` ends with `-` followed by `slugName(tag)` (the tag is one or more whole trailing words of the name: `[GROTHER]` and `[ERNIE GROTHER]` both reach `Ernie Grother`, but the second resolves through `castKey` and is no finding; `[HAND PIM]` reaches `Dock Hand Pim`; `[DOCK]` reaches nothing). When no entry or more than one entry ends that way, the finding has no `suggest` key at all. A row with `suggest` shows, under its sentence, the quiet line `The cast index has Ernie Grother: tag the full name, [ERNIE GROTHER].` (the bracket is `suggest` in upper case) and offers **no Add button**, since Add would file a second seat for a cast member the show has; the editor link stays. A `"no-voice"` finding never carries `suggest`.
- **"Add <Name>"** appends `- <Name> (guest, speaks)` to the outline's `## Cast` section (creating the section at the end of the outline if it has none), where `<Name>` is the finding's `name`: the tag in title case for `"no-entry"` (`[DOCK HAND PIM]` → `Dock Hand Pim`), the index entry's display name for `"no-voice"`, except that when an outline `## Cast` line already resolves through `castKey` to that entry, `<Name>` is that line's own spelling (`Pim` for the line `- Pim (recurring)`), so Add rewrites the line that is there instead of appending a second name for one seat. When the section already lists the name without `speaks` (`- Harbor (location)`), Add writes `, speaks` inside that line's parentheses (`- Harbor (location, speaks)`) instead of adding a second line; a line that already carries `speaks` is left alone. For `"no-voice"` the button reads "Add <Name> as a speaker in this episode's cast" and a quiet line under the sentence says "The casting stop will ask for the voice.", because the index entry exists and what the click changes is only the outline's claim that the entry speaks here. It is the one write the console makes to a file the open gate does not list. `editableArtifact`'s rule — the outline is not editable at the script gate "because nothing downstream would notice the edit" — does not hold for the Cast section: `refs-ready` reads exactly that section downstream, so this write is fenced on its own: the open gate must be `script-gate`, the run lock must not be held, and the write publishes a `file` notice for the outline like any editor save.
- **"Open the editor"** is the existing edit link for the script.
- The lines refresh on every `file` notice for the script, so a corrected typo disappears on save.
- **Approve with findings standing** asks once, in the browser's confirm: "The script still names N speaker(s) or preset(s) that is/are not ready. Approve anyway?" (a voiceless entry is known to the show, so the older wording "unknown" was false for it; changed in the follow-ups fix wave of 2026-12-27) Approval is not blocked: the manifest step's hard error remains the backstop, and the showrunner may know better.

**The template show carries the same law.** `tools/templates/canon/pipeline-artifacts.md` gains the "Channel and room presets" subsection in Harbor Lights names (fix wave F2), so a new show's attribution law and its tts-script prompt agree.

**Where it lives.** A read-only route `GET …/runs/:run/script-check` answering `ScriptCheck`, `{ findings: ScriptFinding[]; notices: string[] }` (`findings` for the run's script, and `notices`, the config-load sentences of §5.6, which the Gate page shows as quiet lines above the findings whenever there are any, with findings or without; `notices` is `[]` on every early return below; an empty list when no gate is open, when the open gate is not `script-gate`, or when the script or the cast index cannot be read); a write route `POST …/runs/:run/cast-line` with body `{ name }`; the pure scan `scriptFindings(script, index, outlineCast, presets)` beside Task 3's `scriptMarks` in `console/server/script-marks.ts`, unit-tested on Harbor Lights. `ScriptFinding`'s speaker shape is `{ kind: "speaker"; why: "no-entry" | "no-voice"; tag; name; line; suggest?: string }` (`suggest` since 2026-12-28, on `"no-entry"` only); the row grouping is the pure `standingFindings(findings): { finding: ScriptFinding; paragraphs: number }[]` in `console/src/projections.ts`, unit-tested there, and the Gate page draws rows and counts the confirm from it. `outlineCast` is the parsed `## Cast` entries with their tags, since the check must know which lines say `speaks`. Both `scriptCheck` and `scriptMarks` read the show config afresh per request (§5.6, "The config is read from `showrunner.json` on every request") and hand that config to `loadCastIndex` too.

## 6 · Left to the builder

- Exact wording of the prompt paragraphs, within §5.3's rules.
- How `show-config.ts` fills the `{}` default (follow the row table's existing pattern for defaulted keys).
- The Dead Light commit's branch: Ryan's call at the time, since the show checkout is on an episode branch.
- The legend's CSS: follow the editor's existing `editor-head` and `quiet` styles; no new colour.

## 7 · Change log

- 2026-12-26 — approved; §5.6 (editor legend) and §5.7 (script-gate check) added at Ryan's request; seven presets ruled in.
- 2026-12-26, fix wave after the whole-branch review — `over`, NAME and PRESET all matched without regard to case (§5.1); an unreadable cast index answers no findings (§5.7); a bare `over` is a preset finding (§5.7); the template canon carries the law (§5.7). Deferred to Ryan: a tag that resolves to a cast entry with no usable voice passes the check today (spec widening); the console reads `showrunner.json` once at startup, so a preset added to the table needs a console restart to reach the check and the legend.
- 2026-12-26, later still, Ryan's legend request ("mouse over hints/tips"; "just 2 or 3 examples"; "sibling table is fine") — every legend item carries a hover text (§5.6); the Speakers row shows three tags and the rule instead of the roster (§5.6); `audio.fxPresetNotes` is the optional sibling table the preset hovers read (§5.2). Built by the follow-ups plan's Tasks 3 and 4.
- 2026-12-26, later, Ryan's two rulings ("yes flag it, and re-read the table on each request"; built by `docs/plans/2026-12-26-over-fx-mark-followups.md`) — a speaker finding is any tag that is not a ready speaker, with `why` telling "no-entry" from "no-voice", and only an outline line tagged `speaks` silences it (§5.7); "Add" writes `, speaks` into an existing outline line rather than a second line (§5.7); the legend route and the script-gate check read `showrunner.json` on every request, falling back to the startup config when the file does not load (§5.6, §5.7).
- 2026-12-27, fix wave after the follow-ups plan's whole-branch review — an outline `## Cast` line that resolves through `castKey` to the tagged entry silences the finding and is the line Add rewrites, so one seat is never named twice (§5.7); the approve confirm says "not ready" instead of "unknown", because a voiceless entry is known to the show (§5.7).
- 2026-12-27, Ryan's answer to the whole-branch reviewer's two questions ("write the spec amendments and plan, then run it"; built by `docs/plans/2026-12-27-config-load-signals.md`) — a bad `audio.fxPresetNotes` value is dropped with a warning in the new `ShowConfig.warnings`, never refused (§5.2); the legend route and the script-gate check answer `notices`, naming a `showrunner.json` that did not load and carrying the loader's warnings, and both pages show them as quiet lines (§5.6, §5.7).
- 2026-12-28, after s02e05's script gate ("I don't understand #1"; "do it"; built by `docs/plans/2026-12-28-script-check-names.md`) — the Gate page shows one row per name with the paragraph count, and the approve confirm counts rows, not paragraphs (§5.7); a `"no-entry"` finding whose tag is the trailing words of exactly one index entry's name carries `suggest`, the row names that entry and offers no Add button; the lookup itself stays strict (§5.7, Ryan's ruling of 2026-12-28).
