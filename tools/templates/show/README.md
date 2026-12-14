# {{show.showName}}

This repository is the show. Everything that makes {{show.showName}} what it is lives here — the bible, the episodes, the prompts the agents run, and the generated production files. The engine that runs the pipeline lives in a separate repository and contains nothing about this show: it reads `showrunner.json` and the prompts in `prompts/` and does what they say. One engine, many shows.

## The layout

| Path | Holds |
|---|---|
| `showrunner.json` | The show's config: its name and slug ({{show.showSlug}}), the model tiers, the directory names, the audio, visual, video and publishing settings every step reads. |
| `Canon/` | The bible — the premise, the arc, the voice, the look, the laws, the ledger — plus one sheet per recurring character, species, location and faction. `Canon/README.md` is its index. |
| `Episodes/` | One directory per episode: the premise, the locked beats, the outline, the script. `Episodes/_TEMPLATE/outline.md` is the format an outline must take. |
| `Production/` | Everything generated: the TTS manifest, the audio, the images, the video timeline, the publish kit. Binaries are gitignored and regenerable; manifests are committed. `Production/setup/` holds the record of the bible interview. |
| `Canon/cast.json` | **The cast index: the one record of who has a sheet, a face and a voice.** One entry per character, species, location and motif, keyed by the slug of its name. A subject is castable once its entry names a `face.ref` that is on disk, and a speaking character once its `voice.status` contains LOCKED. Every probe, script and prompt reads this file. |
| `Canon/refs.json`, `Production/voice-refs/refs.json` | The two registries the index replaced. They are scaffolded for a new show and read once, by `scripts/cast-index-build.py`, which merges them into the index; nothing in the pipeline reads them. |
| `prompts/` | Every agent prompt the pipeline runs, one file per step. These are yours to edit; the engine only reads them. See `prompts/README.md`. |
| `.gitignore` | Derived from the directory names in `showrunner.json`, so generated binaries stay out of git. |

## Your first episode

**1. Write the premise.** Create `Episodes/s01e01/premise.md` and write three sentences: what happens, whose episode it is, and what it must pay. That is the whole input the pipeline needs to begin — the outline agent turns it into beats, and every later step works from what the step before it produced.

**2. Lock the beats, if you want to.** `Episodes/s01e01/locked-beats.md` is optional, and binding where it exists: anything you write there the outline may not change. Leave it out and the outline agent decides the beats itself, and you approve or reject them at the outline gate.

**3. Launch it.** Start the console from the engine repository and point it at this directory:

```
node console/dist/server/main.js --show <this directory> --engine-root <the engine repository>
```

Open it in a browser, find the episode, and press **Launch**.

**4. Expect to stop twice: once for the index, once for the cast.** A new show has no `Canon/cast.json`, and the run refuses at its second step — `bible-ready` — with the one command that builds one:

```
uv run scripts/cast-index-build.py --show-root <this directory>          # the merge, printed
uv run scripts/cast-index-build.py --show-root <this directory> --write  # once you have read it
```

With the index in place the run goes on until it needs a face or a voice, and halts at `NEEDS_REFS` until **every subject the outline's `## Cast` names has a `face.ref` on disk** and **every one of them tagged `speaks` has a `voice` whose status contains LOCKED** — both in `Canon/cast.json`. The stop names exactly who is missing and what they are missing.

Two scripts are how you clear that second stop. Both belong to the engine and are run **from the engine repository**, because `uv run` reads the dependency block in the script's own file; `--show-root` is how you point them back at this show.

```
uv run --project scripts scripts/audition.py render --show-root <this directory> \
    --character <slug> --voice <voice id or elevenlabs.io library URL>

uv run scripts/design-visual.py <subject-key> --briefs <a JSON file of briefs> \
    --show-root <this directory>
```

`audition.py render` renders the character's own quoted lines from the episode script through that candidate voice and writes `Production/casting/<slug>/<voice id>-take<N>.wav`, logging each take in `audition-log.json` beside it; `--fx` tries an ffmpeg `-af` chain on the take. It never files a voice. The workflow is: browse and shortlist candidates on the console's Casting page, run `scripts/audition.py render` to hear them on the character's own lines, then run `scripts/audition.py file` for the one that is the character. `file` writes the seat in `Canon/cast.json`, calibrates it, and commits; nobody edits that JSON by hand.

`design-visual.py` takes one subject key from `Canon/cast.json` and a briefs file — a JSON list of strings, one brief per candidate — and makes one hosted render per brief into the directory `visual.candidatesDir` names, as `<key>-1.png`, `<key>-2.png`, and so on. The briefs are the variation: write each one as a distinct description of the same subject rather than re-rolling one description, and `baseline_prompt` in that subject's index entry is your starting point for them, not the prompt the script sends. A candidate already on disk is kept and costs no call, so a re-run after a partial failure renders only what is missing. The script prints the `cp` command that locks the candidate you pick into `Canon/characters/<Name>/reference.png`, and the `face.ref` to set beside it.

This stop is deliberate. A voice and a face are decisions a person makes by ear and by eye, and the pipeline will wait for you rather than invent them.

## Two conventions the pipeline reads by machine

A change to either of these breaks the pipeline and not merely a prompt.

**The outline's `## Cast` section is the pipeline's NEEDS_REFS source**: every line in it reads `- <Name> (<tags>)`, tags drawn from `recurring`, `guest`, `speaks` and `location`, and `parseCastSection` in the engine's `engine/src/needs.ts` silently ignores any line in the section that does not match that grammar.

**The shot list's `source` field is the pipeline's NEEDS_IMAGES source**: each shot in `Production/<episodeId>/images/prompts.json` is `"pipeline"` (the default, and what the renderer makes) or `"showrunner"` (a shot the showrunner makes by hand, which the renderer never touches and which holds the run at NEEDS_IMAGES until its PNG is on disk).

## After editing the bible

Run `bible-check --show <this directory>`. It names every bible file that is missing or empty and every section a prompt reads by name that the file does not carry. A prompt that reads an absent section gets a silent partial read, which is the one failure that does not announce itself, so check after every edit to `Canon/`.
