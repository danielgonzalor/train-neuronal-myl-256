import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { executeFixtureV2, loadCatalog } from "./motor.mjs";

const rootDir = new URL("..", import.meta.url);
const catalogPath = new URL("r4/data/cartas.canonicas.v2.json", rootDir);
const fixturesDir = new URL("r4/fixtures/", rootDir);
const outDir = new URL("logs/replays/", rootDir);

mkdirSync(outDir, { recursive: true });

const catalog = loadCatalog(JSON.parse(readFileSync(catalogPath, "utf8")));
const fixtureFiles = readdirSync(fixturesDir).filter((f) => f.endsWith(".json")).sort();

let generated = 0;
for (const file of fixtureFiles) {
  try {
    const fixture = JSON.parse(readFileSync(new URL(file, fixturesDir), "utf8"));
    const replay = executeFixtureV2(catalog, fixture, "p1");
    const outName = `${basename(file, ".json")}.json`;
    writeFileSync(
      join(outDir.pathname.replace(/^\/([A-Za-z]:)/, "$1"), outName),
      JSON.stringify(replay, null, 2),
      "utf8"
    );
    generated++;
    console.log(`OK ${outName}: ${replay.frames.length} frames`);
  } catch (err) {
    console.warn(`SKIP ${file}: ${err.message}`);
  }
}
console.log(`Total replays generated: ${generated}`);
