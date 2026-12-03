#!/usr/bin/env node
/**
 * Game-data pipeline orchestrator (run on a developer machine after each Dead by Daylight update).
 *
 *   npm run game-data:update                      full run, proposal only (the site is not modified)
 *   npm run game-data:update -- --apply --approve publish the reviewed constants to src/data/generated
 *
 * Steps: 1 installed version · 2 mappings compatibility · 3 export (read-only) · 4 snapshot ·
 *        5 diff with the previous version · 6 constants proposal + review report · 7 optional apply.
 *
 * Options: --game <dir> --fmodel-data <dir> --mappings <file.usmap> --offline --skip-export --build-extractor
 * Nothing here writes to the game folder; all outputs go to the git-ignored .data/ folder.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/cli.mjs";
import { diffSnapshots, renderSnapshotDiff } from "./lib/snapshot-diff.mjs";
import { pickMappings } from "./lib/mappings.mjs";
import { EXPORT_FILTER } from "./sources.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseArgs(process.argv.slice(2));
const dataRoot = join(root, ".data", "game-extract");
const extractor = join(root, ".data", "dbd-extractor-bin", process.platform === "win32" ? "dbd-extractor.exe" : "dbd-extractor");
const fmodelData = args["fmodel-data"] ?? process.env.FMODEL_DATA_DIR ?? join(root, "maps", ".data");
const common = ["--fmodel-data", fmodelData, ...(args.game ? ["--game", args.game] : [])];

if (args["build-extractor"] || !existsSync(extractor)) buildExtractor();

step("1. Version installée");
const info = JSON.parse(run(extractor, ["info", ...common]).stdout);
const version = info.build?.Version ?? fail("Version du jeu introuvable (manifeste Epic absent).");
console.log(`   ${info.build.VersionString} · ${info.mountedArchives} archives · ${info.packages} packages`);

step("2. Compatibilité des mappings");
let mappings = args.mappings ?? null;
if (!mappings) {
  const choice = await pickMappings({ version, branch: info.build.Branch, offline: Boolean(args.offline), cacheDir: join(root, ".data", "mappings"), localDirs: [join(fmodelData, "mappings")] });
  mappings = choice.path;
  for (const warning of choice.warnings) console.warn(`   ⚠️ ${warning}`);
}
console.log(`   ${mappings}`);
const withMappings = [...common, "--mappings", mappings];

const versionDir = join(dataRoot, version);
const exportDir = join(versionDir, "json");
if (!args["skip-export"]) {
  step("3. Export en lecture seule des ressources suivies");
  await mkdir(exportDir, { recursive: true });
  run(extractor, ["export", ...withMappings, "--out", exportDir, "--filter", EXPORT_FILTER], { allowFailure: true });
  const report = JSON.parse(await readFile(join(exportDir, "_export-report.json"), "utf8"));
  console.log(`   ${report.exported}/${report.requested} packages exportés`);
  if (report.failed) console.warn(`   ⚠️ ${report.failed} packages illisibles : mappings probablement incompatibles (voir _export-report.json).`);
  run(extractor, ["types", ...withMappings, "--out", join(versionDir, "types.json")]);
}

step("4. Snapshot normalisé");
const snapshotPath = join(versionDir, "snapshot.json");
run(process.execPath, [join(root, "scripts/game-data/collect-game-data.mjs"), "--export", exportDir, "--out", snapshotPath]);

step("5. Comparaison avec la version précédente");
const previousVersion = await findPreviousVersion(version);
if (previousVersion) {
  const previous = JSON.parse(await readFile(join(dataRoot, previousVersion, "snapshot.json"), "utf8"));
  const next = JSON.parse(await readFile(snapshotPath, "utf8"));
  const diff = diffSnapshots(previous, next);
  await writeFile(join(versionDir, `diff-from-${previousVersion}.md`), renderSnapshotDiff(previous, next, diff));
  console.log(`   ${previousVersion} → ${version} : +${diff.added.length} −${diff.removed.length} ~${diff.changed.length}`);
} else console.log("   Aucune version précédente dans .data/game-extract.");

step("6. Proposition de constantes et rapport de revue");
const buildArgs = [join(root, "scripts/game-data/build-constants.mjs"), "--snapshot", snapshotPath, ...(args.apply ? ["--apply"] : []), ...(args.approve ? ["--approve"] : [])];
const result = run(process.execPath, buildArgs, { allowFailure: true });
if (result.status === 3) console.log("   Des valeurs ont changé : lire constants-review.md puis relancer avec --apply --approve.");
else if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`\nRapport : ${join(versionDir, "constants-review.md")}`);

function step(title) {
  console.log(`\n${title}`);
}

function run(command, commandArgs, { allowFailure = false } = {}) {
  const result = spawnSync(command, commandArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.stderr) process.stderr.write(result.stderr.split("\n").map((line) => (line ? `   ${line}` : line)).join("\n"));
  if (result.status !== 0 && !allowFailure) fail(`${command} ${commandArgs[0]} a échoué (code ${result.status}).`);
  return result;
}

function buildExtractor() {
  step("0. Compilation de tools/dbd-extractor (SDK .NET 10 requis)");
  // Prefers the SDK installed locally in .data/dotnet (the extractor targets .NET 10).
  const localDotnet = join(root, ".data", "dotnet", process.platform === "win32" ? "dotnet.exe" : "dotnet");
  const dotnet = process.env.DOTNET ?? (existsSync(localDotnet) ? localDotnet : "dotnet");
  run(dotnet, ["build", join(root, "tools/dbd-extractor/DbdExtractor.csproj"), "-c", "Release", "-o", dirname(extractor)]);
}

async function findPreviousVersion(current) {
  if (!existsSync(dataRoot)) return null;
  const versions = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name !== current && existsSync(join(dataRoot, entry.name, "snapshot.json")))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const older = versions.filter((name) => name.localeCompare(current, "en", { numeric: true }) < 0);
  return older.at(-1) ?? null;
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}
