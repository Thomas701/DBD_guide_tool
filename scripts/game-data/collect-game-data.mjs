#!/usr/bin/env node
/**
 * Step 2 of the game-data pipeline: reads the JSON exports produced by tools/dbd-extractor and
 * writes one normalised snapshot (tunables, overrides, emblem/"MMRScore" data) per game version.
 *
 *   node scripts/game-data/collect-game-data.mjs --export .data/game-extract/10.3.0/json --out .data/game-extract/10.3.0/snapshot.json
 *
 * The snapshot only contains numbers, row names and developer descriptions: it is a derived index,
 * not a copy of the game archives, and it stays in the git-ignored .data/ folder.
 */
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { extractCharacters, extractNumericProperties, extractTunableOverrides, extractTunableRows, findAmbiguousTableIds, packagePathFromExportFile, tunableKey } from "./lib/tunables.mjs";
import { extractMmrScoreData } from "./lib/mmr-score.mjs";
import { parseArgs } from "./lib/cli.mjs";
import { PROPERTY_ASSETS } from "./sources.mjs";

const args = parseArgs(process.argv.slice(2));
const exportRoot = resolve(args.export ?? fail("--export <folder> is required"));
const output = resolve(args.out ?? join(dirname(exportRoot), "snapshot.json"));

const report = JSON.parse(await readFile(join(exportRoot, "_export-report.json"), "utf8").catch(() => "{}"));
const files = await listJsonFiles(exportRoot);
const tunables = [];
const overrides = [];
const jsonByPackage = new Map();
const characters = new Map();
const emptyDataTables = [];
let unreadable = 0;


for (const file of files) {
  const packagePath = packagePathFromExportFile(relative(exportRoot, file));
  if (packagePath.startsWith("_")) continue;
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch {
    unreadable += 1;
    continue;
  }
  tunables.push(...extractTunableRows(parsed, packagePath));
  overrides.push(...extractTunableOverrides(parsed, packagePath));
  // Empty DataTables: either rows loaded at runtime by the BhvrData plugin (most of them in 10.3.0:
  // ItemDB, CustomizationItemDB...) or a row struct missing from the mappings. Listed for review.
  if (Array.isArray(parsed) && parsed.some((entry) => entry?.Type === "DataTable" && entry.Rows && Object.keys(entry.Rows).length === 0)) emptyDataTables.push(packagePath);
  if (PROPERTY_ASSETS.some((pattern) => pattern.test(packagePath))) tunables.push(...extractNumericProperties(parsed, packagePath));
  if (/CharacterDescription/.test(packagePath)) for (const character of extractCharacters(parsed)) characters.set(character.code, character);
  if (packagePath.includes("/Data/MMRScore/")) jsonByPackage.set(packagePath, parsed);
}

const duplicates = findDuplicateKeys(tunables);
const snapshot = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  build: report.build ?? null,
  mappings: report.mappings ?? null,
  exportedPackages: report.exported ?? null,
  unreadableFiles: unreadable,
  tunables: tunables.sort((a, b) => tunableKey(a).localeCompare(tunableKey(b))),
  duplicateTunableKeys: duplicates,
  ambiguousTableIds: findAmbiguousTableIds(tunables),
  emptyDataTables: emptyDataTables.sort(),
  overrides,
  characters: [...characters.values()].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true })),
  mmrScore: extractMmrScoreData(jsonByPackage),
};

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(snapshot, null, 2)}\n`);
if (emptyDataTables.length) console.error(`note: ${emptyDataTables.length} DataTables have no cooked rows (runtime BhvrData content, or struct missing from mappings)`);
console.error(`${tunables.length} tunables, ${overrides.length} overrides, ${snapshot.mmrScore.categories.length} emblem categories -> ${output}`);

async function listJsonFiles(root) {
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => join(entry.parentPath ?? entry.path, entry.name));
}

function findDuplicateKeys(rows) {
  const seen = new Map();
  for (const row of rows) seen.set(tunableKey(row), (seen.get(tunableKey(row)) ?? 0) + 1);
  return [...seen].filter(([, count]) => count > 1).map(([key]) => key);
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}
