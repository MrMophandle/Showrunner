// console/test/fixtures/fake-audition.mjs — an audition.py stand-in for the server's tests.
//
// It records the argv it was called with (one JSON line per call, so tests assert the exact
// command the server built), then plays the part: `render` writes one take WAV unless
// FAKE_AUDITION_MODE=fail makes it print `boom` to stderr and exit 2; `file` just exits 0.
// FAKE_AUDITION_PRODUCTION_DIR overrides the production directory, as the worker fixtures do.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const [subcommand, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 2) {
  if (rest[i].startsWith("--")) args[rest[i].slice(2)] = rest[i + 1];
}
const prod = process.env.FAKE_AUDITION_PRODUCTION_DIR ?? "Production";
const dir = path.join(args["show-root"], prod, "casting", args.character);
await mkdir(dir, { recursive: true });
await appendFile(path.join(dir, "fake-audition-argv.jsonl"), JSON.stringify({ subcommand, args }) + "\n");

if (process.env.FAKE_AUDITION_MODE === "fail") {
  console.error("boom");
  process.exit(2);
}
if (subcommand === "render") {
  await writeFile(path.join(dir, `${args.voice}-take1.wav`), "RIFFfake");
}
process.exit(0);
