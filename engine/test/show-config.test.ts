import { describe, it, expect } from "vitest";
import path from "node:path";
import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadShowConfig, seasonOf, resolveShowPath, formatFilename, mixFilename, ShowConfigError, DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX, SHOW_CONFIG_FILE, SHOW_CONFIG_KEYS } from "../src/show-config.js";

const good = {
  showName: "Harbor Lights", showSlug: "HarborLights", promptsDir: "prompts",
  models: { medium: "m-mid", large: "m-large", writer: "m-writer" },
  // Annotated, not inferred: a bare [1, 1] is number[], and seasonOf takes [number, number].
  airMap: { ep01: [1, 1], ep02: [1, 2] } as Record<string, [number, number]>,
  output: { nasRoot: "/Volumes/media/HarborLights" },
};
async function root(cfg: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "show-"));
  await writeFile(path.join(dir, SHOW_CONFIG_FILE), JSON.stringify(cfg));
  return dir;
}

describe("loadShowConfig", () => {
  it("loads a minimal valid config", async () => {
    const cfg = await loadShowConfig(await root(good));
    expect(cfg.showName).toBe("Harbor Lights");
    expect(cfg.models.writer).toBe("m-writer");
    expect(cfg.airMap["ep02"]).toEqual([1, 2]);
  });
  it("names the missing file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "show-"));
    await expect(loadShowConfig(dir)).rejects.toThrow(/showrunner\.json/);
  });
  it("names the first missing required key", async () => {
    const { models, ...rest } = good; void models;
    await expect(loadShowConfig(await root(rest))).rejects.toThrow(ShowConfigError);
    await expect(loadShowConfig(await root(rest))).rejects.toThrow(/models/);
    await expect(loadShowConfig(await root({ ...good, models: { medium: "m" } }))).rejects.toThrow(/models\.large/);
  });
  it("rejects a malformed airMap entry", async () => {
    await expect(loadShowConfig(await root({ ...good, airMap: { ep01: [1] } }))).rejects.toThrow(/airMap\.ep01/);
  });
  it("rejects an airMap key that is not a production id", async () => {
    // The air map answers "which season did this production id air in", so every key must be a
    // production id — an epNN. A key that parseEpisodeId refuses at all ("ep1", one digit) and a
    // key that parses as an aired id ("s01e01") are both rejected, the second because an aired id
    // already carries its season in the id and looking it up here would let the two disagree.
    await expect(loadShowConfig(await root({ ...good, airMap: { "ep1": [1, 1] } }))).rejects.toThrow(ShowConfigError);
    await expect(loadShowConfig(await root({ ...good, airMap: { "ep1": [1, 1] } }))).rejects.toThrow(/airMap\.ep1\b/);
    await expect(loadShowConfig(await root({ ...good, airMap: { "s01e01": [1, 1] } }))).rejects.toThrow(/airMap\.s01e01\b/);
    await expect(loadShowConfig(await root({ ...good, airMap: { "s01e01": [1, 1] } }))).rejects.toThrow(/production id/);
  });

  it("defaults agents.autoRetryWeeklyUtilizationMax to 65, loads a configured integer, and refuses anything else by name", async () => {
    // The ceiling decides whether the engine waits five hours and retries a step on its own
    // authority (Ryan's ruling of 2026-10-15), so the loader materialises the group rather than
    // leaving it absent: a config that names neither the group nor the key still answers the
    // question, and every reader gets the same answer without repeating the default.
    expect((await loadShowConfig(await root(good))).agents?.autoRetryWeeklyUtilizationMax).toBe(DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX);
    expect(DEFAULT_AUTO_RETRY_WEEKLY_UTILIZATION_MAX).toBe(65);
    expect((await loadShowConfig(await root({ ...good, agents: {} }))).agents?.autoRetryWeeklyUtilizationMax).toBe(65);
    expect((await loadShowConfig(await root({ ...good, agents: { autoRetryWeeklyUtilizationMax: 40 } }))).agents?.autoRetryWeeklyUtilizationMax).toBe(40);
    // 0 and 100 are the ends of the range and are legal: 0 never auto-retries, 100 always does.
    expect((await loadShowConfig(await root({ ...good, agents: { autoRetryWeeklyUtilizationMax: 0 } }))).agents?.autoRetryWeeklyUtilizationMax).toBe(0);
    expect((await loadShowConfig(await root({ ...good, agents: { autoRetryWeeklyUtilizationMax: 100 } }))).agents?.autoRetryWeeklyUtilizationMax).toBe(100);

    // Refused rather than coerced or rounded: a ceiling nobody chose is worse than a config
    // refused by name, and the name is in the message so the operator is pointed at the line.
    for (const bad of [101, -1, "65", 65.5, true, null]) {
      const dir = await root({ ...good, agents: { autoRetryWeeklyUtilizationMax: bad } });
      await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(ShowConfigError);
      await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(/agents\.autoRetryWeeklyUtilizationMax/);
    }
    // A group that is not an object at all is refused by the group's name.
    await expect(loadShowConfig(await root({ ...good, agents: 65 }))).rejects.toThrow(/agents/);
  });

  it("materialises audio.fxPresets as {} when the audio block is absent, keeps a configured table, and refuses a bad one by name", async () => {
    // The tts-script prompt renders {{show.audio.fxPresets}}, and prompt-template refuses a null
    // hole, so the loader answers {} rather than leaving the key absent (spec 2026-12-26 §5.2).
    expect((await loadShowConfig(await root(good))).audio?.["fxPresets"]).toEqual({});
    expect((await loadShowConfig(await root({ ...good, audio: { sampleRate: 24000 } }))).audio?.["fxPresets"]).toEqual({});
    const table = { COMMS: "highpass=f=400,lowpass=f=3000", HALL: "aecho=0.8:0.88:60|120:0.4|0.25,lowpass=f=6000" };
    const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresets: table } }));
    expect(cfg.audio?.["fxPresets"]).toEqual(table);
    // The rest of the audio bag is untouched by the materialisation.
    expect((await loadShowConfig(await root({ ...good, audio: { sampleRate: 24000, fxPresets: table } }))).audio?.["sampleRate"]).toBe(24000);
    for (const bad of [3, null, "", true, ["x"]]) {
      const dir = await root({ ...good, audio: { fxPresets: { COMMS: bad } } });
      await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(ShowConfigError);
      await expect(loadShowConfig(dir), JSON.stringify(bad)).rejects.toThrow(/audio\.fxPresets\.COMMS/);
    }
    // A table that is not an object is refused by the table's name.
    await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: "COMMS" } }))).rejects.toThrow(/audio\.fxPresets/);
    await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: ["COMMS"] } }))).rejects.toThrow(/audio\.fxPresets/);
  });
  it("carries an audio.fxPresets row defaulted to {}", () => {
    expect(SHOW_CONFIG_KEYS.find((k) => k.path === "audio.fxPresets")?.default).toEqual({});
  });
  it("materialises audio.fxPresetNotes as {} when absent and keeps a configured table, with warnings: []", async () => {
    const absent = await loadShowConfig(await root(good));
    expect(absent.audio?.["fxPresetNotes"]).toEqual({});
    expect(absent.warnings).toEqual([]);
    const notes = { COMMS: "a radio link", HALL: "a big empty volume", DOCK: "a stray note for a preset fxPresets does not name" };
    const kept = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: notes } }));
    expect(kept.audio?.["fxPresetNotes"]).toEqual(notes);
    expect(kept.warnings).toEqual([]);
  });
  it("drops a bad audio.fxPresetNotes value with a warning and keeps the rest", async () => {
    for (const bad of [3, null, "", true, ["x"]]) {
      const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: { COMMS: bad, HALL: "a big empty volume" } } }));
      expect(cfg.audio?.["fxPresetNotes"], JSON.stringify(bad)).toEqual({ HALL: "a big empty volume" });
      expect(cfg.warnings, JSON.stringify(bad)).toEqual(["showrunner.json: audio.fxPresetNotes.COMMS was ignored: it must be a non-empty string (one sentence describing the preset)"]);
    }
    for (const table of ["COMMS", ["COMMS"], 7]) {
      const cfg = await loadShowConfig(await root({ ...good, audio: { fxPresetNotes: table } }));
      expect(cfg.audio?.["fxPresetNotes"], JSON.stringify(table)).toEqual({});
      expect(cfg.warnings, JSON.stringify(table)).toEqual(["showrunner.json: audio.fxPresetNotes was ignored: it must be an object of preset name → one-sentence description"]);
    }
    // fxPresets is still refused, and a refusal is not a warning.
    await expect(loadShowConfig(await root({ ...good, audio: { fxPresets: { COMMS: 7 } } }))).rejects.toThrow(/audio\.fxPresets\.COMMS/);
  });
  it("carries an audio.fxPresetNotes row defaulted to {}", () => {
    expect(SHOW_CONFIG_KEYS.find((k) => k.path === "audio.fxPresetNotes")?.default).toEqual({});
  });

  it("audio.castingLanguage defaults to en and audio.guestRefsDir is gone", async () => {
    await loadShowConfig(await root(good));
    expect(SHOW_CONFIG_KEYS.find((k) => k.path === "audio.castingLanguage")?.default).toBe("en");
    expect(SHOW_CONFIG_KEYS.some((k) => k.path === "audio.guestRefsDir")).toBe(false);
    // a config still carrying the retired key loads fine — unknown keys are tolerated
    await expect(loadShowConfig(await root({ ...good, audio: { sampleRate: 48_000, guestRefsDir: "Production/{episodeId}/guest-refs" } }))).resolves.toBeDefined();
  });

  it("rejects invalid JSON with the file named", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "show-"));
    await writeFile(path.join(dir, SHOW_CONFIG_FILE), "{ not json");
    await expect(loadShowConfig(dir)).rejects.toThrow(/showrunner\.json/);
  });
});

describe("seasonOf", () => {
  it("reads the season off an aired id", () => { expect(seasonOf("s02e01", {})).toBe(2); });
  it("looks a production id up in the air map", () => { expect(seasonOf("ep02", good.airMap)).toBe(1); });
  it("fails for an unmapped production id", () => { expect(() => seasonOf("ep99", good.airMap)).toThrow(ShowConfigError); });
});

describe("resolveShowPath", () => {
  it("joins relative paths and keeps absolute ones", () => {
    expect(resolveShowPath("/show", "prompts")).toBe(path.join("/show", "prompts"));
    expect(resolveShowPath("/show", "/elsewhere/prompts")).toBe("/elsewhere/prompts");
  });
});

describe("filenames", () => {
  it("formats {name} and {name:02d}, and refuses an unknown name", () => {
    expect(formatFilename("{slug} S{season:02d}E{episode:02d}.wav", { slug: "Show", season: 2, episode: 1 })).toBe("Show S02E01.wav");
    expect(formatFilename("{episodeId}.mp4", { episodeId: "ep98" })).toBe("ep98.mp4");
    expect(() => formatFilename("{nope}", { slug: "s" })).toThrow(/unknown name "nope"/);
  });
  it("names the mix from the pattern for an id with a season, and episode.wav otherwise", () => {
    const show = { showName: "S", showSlug: "Show", promptsDir: "prompts", models: { medium: "m", large: "l", writer: "w" }, airMap: { ep10: [1, 10] as [number, number] }, output: { nasRoot: "/nas", mixFilename: "{slug} S{season:02d}E{episode:02d}.wav" } };
    expect(mixFilename(show, "s02e01")).toBe("Show S02E01.wav");
    expect(mixFilename(show, "ep10")).toBe("Show S01E10.wav");
    expect(mixFilename(show, "ep98")).toBe("episode.wav");
    expect(mixFilename({ ...show, output: { nasRoot: "/nas" } }, "s02e01")).toBe("Show S02E01.wav");
  });
});

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts");

describe("SHOW_CONFIG_KEYS", () => {
  it("carries the eight required keys as requiredBy engine or both", () => {
    const required = ["showName", "showSlug", "promptsDir", "models.medium", "models.large", "models.writer", "airMap", "output.nasRoot"];
    for (const p of required) {
      const k = SHOW_CONFIG_KEYS.find((k) => k.path === p);
      expect(k, p).toBeDefined();
      expect(["engine", "both"]).toContain(k!.requiredBy);
    }
  });
  it("names every key a script reads through sc.value or sc.path", async () => {
    // The scripts read their config through exactly two accessors (scripts/lib/showconfig.py).
    // Every `sc.value(cfg, "a", "b")` / `sc.path(cfg, "a", "b", root=…)` site names a dotted key;
    // this test refuses a site whose key the list does not carry, so a new script setting cannot
    // be added without a row here — and `init` builds its config from these rows.
    // Either quote is accepted because a site inside an f-string writes its keys single-quoted
    // (scripts/master-video.py:74), and a quote class that saw only `"` would miss it silently.
    const files = (await readdir(SCRIPTS)).filter((f) => f.endsWith(".py")).map((f) => path.join(SCRIPTS, f));
    files.push(path.join(SCRIPTS, "lib", "showconfig.py"));
    const site = /sc\.(?:value|path)\(\s*cfg\s*,\s*((?:['"][^'"]+['"]\s*,?\s*)+)/g;
    const seen = new Set<string>();
    for (const f of files) {
      const text = await readFile(f, "utf8");
      for (const m of text.matchAll(site)) {
        const dotted = [...m[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]).join(".");
        seen.add(dotted);
      }
    }
    expect(seen.size).toBeGreaterThan(40);
    const known = new Set(SHOW_CONFIG_KEYS.map((k) => k.path));
    const missing = [...seen].filter((k) => !known.has(k)).sort();
    expect(missing).toEqual([]);
  });
  it("has no duplicate paths", () => {
    const paths = SHOW_CONFIG_KEYS.map((k) => k.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
