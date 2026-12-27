import path from "node:path";
import { DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX } from "@showrunner/engine";

/** The three facts about a show that nothing can be derived from and nobody can be interviewed
 *  about: what it is called, the one-word name its files are named with, and where its finished
 *  video lives. Everything else in `showrunner.json` is either a house default or derived from
 *  these three, which is why they are the only arguments `buildShowConfig` takes besides the cast.
 *
 *  `showSlug` names files on disk and in the NAS tree (`output.mixFilename` renders `{slug}`), so
 *  it is letters and digits only; `init` validates it before it reaches here. `nasRoot` is an
 *  absolute path on the author's machine — the show's directory on the NAS, whose parent becomes
 *  `output.nasMount`, the mount the episode pipeline's NAS guard checks for. */
export interface ShowIdentity {
  showName: string;
  showSlug: string;
  nasRoot: string;
}

/** A new show's `showrunner.json`, carrying every key in `SHOW_CONFIG_KEYS` — the engine's own
 *  measured list of what its readers and the Python steps read — with a value for each.
 *
 *  It exists because the keys were previously discoverable nowhere but in the readers, so a new
 *  show's config could only be written by copying an existing show's and editing it, which is how
 *  one show's settings became another show's defaults. Here, every value is one of three things
 *  and the difference is deliberate:
 *
 *  1. **Derived from the identity**: `showName`, `showSlug`, `output.nasRoot`, `output.nasMount`
 *     (the NAS root's parent), `video.titleCard.text` (the name in upper case),
 *     `publish.playlistName`, `publish.standingCopy.weekly` and `audio.mainCast` (the narrator
 *     plus the cast the `world-overview` interview recorded).
 *  2. **Left empty, because a new show cannot know it yet**: `publish.playlistUrl`,
 *     `publish.tags` and `airMap`. Inheriting another show's value for any of these is worse than
 *     an empty one: a wrong playlist, another show's genre tags, or another show's air dates.
 *  3. **A house default**: the model tiers, the directory names, the filename patterns, the audio
 *     numbers, the frame size, the loudness targets and the weekly auto-retry ceiling
 *     (`agents.autoRetryWeeklyUtilizationMax`). These are the engine's and the scripts'
 *     own operating points rather than anything about a particular show, and an author who wants
 *     different ones edits `showrunner.json`, which is one file and is read by everything.
 *
 *  The four directory keys are written unconditionally and `init` exposes no flag for them: the
 *  prompt templates still carry literal `Canon/` paths in seventeen places, so a show that renamed
 *  its canon directory would fail silently at the first prompt that read one.
 *
 *  `airMap` is `{}` and that is the only honest value for a new show. It maps a *production* id
 *  (`epNN`) to `[season, episode]` for episodes that aired before the rename to the `sXXeYY`
 *  grammar; `loadShowConfig` refuses any key in it that is not a production id, and `seasonOf`
 *  reads an aired id's season off the id itself and never consults the map. A show that starts at
 *  `s01e01` therefore has nothing it could legally or usefully put there.
 *
 *  Returns a plain record rather than a `ShowConfig` because it is written as JSON and read back
 *  through `loadShowConfig`, which is the validator: `init` writes the file and then loads it, so
 *  the config every later step uses has been through the same door a show's own config goes
 *  through.
 *
 *  `cast` is the recurring cast's names, which the config needs for `audio.mainCast` — the speaker
 *  keys a TTS manifest may use without a guest voice reference on disk. It is empty when `init`
 *  first writes the file, because the cast is not known until the `world-overview` interview is
 *  answered; `init` rewrites that one key afterwards. */
export function buildShowConfig(id: ShowIdentity, cast: string[]): Record<string, unknown> {
  return {
    showName: id.showName,
    showSlug: id.showSlug,
    promptsDir: "prompts",
    canonDir: "Canon",
    episodesDir: "Episodes",
    productionDir: "Production",
    models: {
      small: "claude-haiku-4-5",
      medium: "claude-sonnet-5",
      large: "claude-opus-4-8",
      writer: "claude-fable-5",
    },
    airMap: {},
    agents: {
      // A house default, not a show's choice: the percentage of the weekly plan quota below which
      // the engine waits out a five-hour usage limit and retries the step itself instead of asking
      // the operator to resume. Written explicitly rather than left to the loader's default so a
      // new show's config shows the author the dial exists.
      autoRetryWeeklyUtilizationMax: DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX,
    },
    output: {
      nasMount: path.dirname(id.nasRoot),
      nasRoot: id.nasRoot,
      finalFilename: "{slug} S{season:02d}E{episode:02d}.mp4",
      mixFilename: "{slug} S{season:02d}E{episode:02d}.wav",
      videoFilename: "episode.mp4",
    },
    audio: {
      sampleRate: 24000,
      loudness: { i: -14, tp: -1.5, lra: 11 },
      voiceDesignLoudnessI: -16,
      roomToneDb: -42,
      roomToneFundamentalHz: 55,
      tailOutSeconds: 1.0,
      titleCardGapSeconds: 7.0,
      titleCardGapMaxSeconds: 8.5,
      sceneTransitionGapSeconds: 3.5,
      sceneTransitionGapMaxSeconds: 4.0,
      authoredPauseRangeSeconds: [0.2, 3.5],
      narratorSpeakerKey: "narrator",
      mainCast: ["narrator", ...cast],
      voiceRefsDir: "Production/voice-refs",
      voiceRegistry: "Canon/voice-registry.md",
      qcRerenderCreditCap: 1000,
      castingLanguage: "en",
      // A preset is a channel or a room (how a line reaches the listener), named by the script's
      // [NAME over PRESET] mark; a character's own treatment lives in the cast entry and the preset stacks on it.
      fxPresets: {
        COMMS: "highpass=f=400,lowpass=f=3000",
        SUIT: "highpass=f=500,lowpass=f=2600,acompressor=threshold=-18dB:ratio=6,volume=3dB",
        PA: "highpass=f=180,aecho=0.7:0.4:14|21:0.22|0.13",
        BULKHEAD: "lowpass=f=900,volume=-4dB",
        HALL: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000",
        LOG: "highpass=f=300,lowpass=f=4000,acrusher=bits=10:mix=0.3",
        BREAKING: "highpass=f=500,lowpass=f=2500,tremolo=f=9:d=0.5",
      },
      // One plain sentence per preset above, under the same keys in the same order: the script
      // editor's marks legend shows a preset's sentence as the hover on its name; the tts-script prompt never reads it.
      fxPresetNotes: {
        COMMS: "a radio link, ship to ship or ship to dock",
        SUIT: "a helmet radio, tight and compressed like a voice-activated mic",
        PA: "the ship's own speakers",
        BULKHEAD: "heard through a hatch or a wall, muffled",
        HALL: "a big empty volume, a hold or a hall",
        LOG: "a played-back recording, slightly degraded",
        BREAKING: "a failing link, chopped and dropping out",
      },
    },
    // The one key of the cast group: where the show keeps its record of who has a sheet, a face
    // and a voice. Written explicitly though it is the engine's own default, so an author reading
    // `showrunner.json` finds the file by name. `init` writes the key and no index: a new show's
    // `Canon/cast.json` is built by `scripts/cast-index-build.py` (the scaffold that writes an
    // empty one is deferred to Plan L2), and the reference probe's one line says so.
    cast: { index: "Canon/cast.json" },
    visual: {
      refs: "Canon/refs.json",
      style: "Canon/visual-style.md",
      auditLaws: "Canon/visual-audit-laws.md",
      castingPileDir: "Canon/characters",
      candidatesDir: "Canon/_candidates",
      shotFrame: [1024, 576],
      // The two constants that are true of every generated frame whatever the show looks like.
      // The look itself is the author's, and `Canon/visual-style.md` is where they state it.
      styleConstants: "no text, no watermark, no signature.",
    },
    video: {
      fps: 30,
      crossfadeSeconds: 1.0,
      compositionId: "Episode",
      titleCard: {
        text: id.showName.toUpperCase(),
        fontFamily: "Georgia, 'Times New Roman', serif",
        colors: { background: "#05070a", type: "#d4d8b8", glow: "rgba(152, 160, 96, 0.25)", stage: "#0f1004" },
        fadeSeconds: 2.0,
      },
    },
    publish: {
      channelName: "[YOUR NAME]",
      playlistUrl: "",
      playlistName: `${id.showName} Season 1`,
      // The season-playlist table scripts/publish-kit.py reads with a {} default; PR #140 added its SHOW_CONFIG_KEYS row without teaching this template to write it.
      playlists: {},
      tags: "",
      category: "Film & Animation",
      standingCopy: {
        weekly: `New episodes weekly. Self-contained stories set in the world of ${id.showName}.`,
        aiDisclosure: "A human dreamed up this world and rules every frame of it. AI helps with the writing, the narration, and the art.",
      },
      guide: "Canon/publishing-guide.md",
    },
  };
}

/** `showrunner.json`'s text as `init` writes it: two-space JSON with a trailing newline, so the
 *  file reads as a file and a later hand edit produces a one-line diff. */
export function showConfigText(config: Record<string, unknown>): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}
