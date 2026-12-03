#!/usr/bin/env node
/**
 * Exports and converts every procedural map (or a selection), then rebuilds the manifest.
 *
 *   node scripts/maps/build-all.mjs [--maps Ind_CoalTower,Frm_Barn] [--seeds 1,2] [--skip-export] [--force]
 *                                   [--fmodel-data maps/.data] [--mappings <file.usmap>] [--game <dir>]
 *
 * Steps per map and seed:
 *   1. export   tools/dbd-extractor export-map (read-only on the game files) → .data/maps/raw/<realm folder>/
 *               skipped when the export report of the same game build already exists (unless --force);
 *   2. convert  scripts/maps/build-map.mjs → .data/maps/web/<map>/seed-<n>/
 *               skipped when the build key (hash of the world file + converter sources) is unchanged;
 *   3. report   differences with the previous conversion (counts, dimensions, distances).
 * Then scripts/maps/build-manifest.mjs and a summary in .data/maps/reports/.
 *
 * Maps of the same realm share their raw folder: their meshes and textures are exported once.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { buildManifest } from "./build-manifest.mjs";
import { exportTileBlueprints } from "./export-tile-blueprints.mjs";
import { diffScenes } from "./lib/report.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseArgs(process.argv.slice(2));
const extractor = join(root, ".data", "dbd-extractor-bin", process.platform === "win32" ? "dbd-extractor.exe" : "dbd-extractor");
const rawRoot = join(root, ".data/maps/raw");
const webRoot = join(root, ".data/maps/web");
const gameVersion = args.version ?? "10.3.0";
const seeds = String(args.seeds ?? "1").split(",").map(Number).filter(Number.isInteger);
const fmodelData = args["fmodel-data"] ?? process.env.FMODEL_DATA_DIR ?? join(root, "maps", ".data");
const mappings = args.mappings ?? join(root, ".data/mappings", "DBD-10.3.0_PTB.usmap");
const common = ["--fmodel-data", fmodelData, "--mappings", mappings, ...(args.game ? ["--game", args.game] : [])];

const manifestPath = join(root, "src/data/generated/maps-manifest.json");
const previousManifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, "utf8")) : { maps: [] };
const selected = args.maps ? new Set(String(args.maps).split(",").map((id) => id.toLowerCase())) : null;
const maps = previousManifest.maps.filter((map) => map.package && (!selected || selected.has(map.id.toLowerCase())));
if (!maps.length) fail("Aucune map à traiter (lancez d'abord build-manifest.mjs, ou vérifiez --maps).");
if (!args["skip-export"] && !existsSync(extractor)) fail(`Extracteur introuvable : ${extractor} (npm run game-data:update -- --build-extractor).`);

const converterKey = await hashFiles([join(root, "scripts/maps/build-map.mjs"), ...(await readdir(join(root, "scripts/maps/lib"))).filter((file) => file.endsWith(".mjs")).map((file) => join(root, "scripts/maps/lib", file))]);
const started = Date.now();
const results = [];
// Tile and nested actor Blueprints (JSON) for the potential spawn points of every map.
if (!args["skip-export"]) await exportTileBlueprints({ extractor, common, force: Boolean(args.force) });

// Navigation: collision exports (.data/maps/collision) and the engine compiled by `npm run build:data`.
const collisionDir = join(root, ".data/maps/collision");
const configDir = join(collisionDir, "config");
const withNav = !args["skip-nav"];
if (withNav && !args["skip-export"] && (args.force || !existsSync(join(configDir, "DeadByDaylight/Config/DefaultEngine.ini")))) {
  // Collision profiles and channels (read-only copy of the two config files).
  const run = spawnSync(extractor, ["export", ...common, "--filter", String.raw`Config/(DefaultEngine|BaseEngine)\.ini$`, "--out", configDir], { encoding: "utf8" });
  if (run.status !== 0) fail(`export de la configuration de collision : ${(run.stderr || "").trim().split("\n").slice(-2).join(" | ")}`);
}
// Only the modules build-nav.mjs runs (other analysis modules do not change the navigation data).
const NAV_MODULES = ["collision-geometry", "collision-profiles", "heightfield", "nav-graph", "nav-format", "navmesh", "profiles", "visibility"];
const navEngineFiles = [join(root, "scripts/maps/build-nav.mjs"), join(root, "dist/src/data/generated/game-constant-values.js"), ...NAV_MODULES.map((name) => join(root, "dist/src/services/map-analysis", `${name}.js`))].filter((file) => existsSync(file));
if (withNav && navEngineFiles.length < 2) fail("moteur de navigation non compilé : lancez `npm run build:data` (ou --skip-nav).");
const navEngineKey = withNav ? await hashFiles(navEngineFiles) : "";

for (const seed of seeds) {
  for (const [index, map] of maps.entries()) {
    const label = `[seed ${seed} · ${index + 1}/${maps.length}] ${map.id}`;
    const result = { map: map.id, seed, export: "skipped", convert: "skipped", nav: "skipped", seconds: 0, changes: [] };
    const begin = Date.now();
    try {
      const realmFolder = map.package.split("/").at(-2);
      const legacy = join(rawRoot, map.id, "shared");
      const rawDir = existsSync(join(legacy, `_export-map.seed-${seed}.json`)) ? legacy : join(rawRoot, realmFolder);
      const reportFile = join(rawDir, `_export-map.${map.id}.seed-${seed}.json`);
      const legacyReport = join(rawDir, `_export-map.seed-${seed}.json`);
      let report = existsSync(reportFile) ? JSON.parse(await readFile(reportFile, "utf8")) : existsSync(legacyReport) ? JSON.parse(await readFile(legacyReport, "utf8")) : null;
      if (report && report.package !== map.package) report = null;
      if (!args["skip-export"] && (args.force || !report)) {
        console.error(`${label}: export…`);
        await mkdir(rawDir, { recursive: true });
        const run = spawnSync(extractor, ["export-map", ...common, "--package", map.package, "--seed", String(seed), "--out", rawDir, "--parallel", String(args.parallel ?? 4)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        if (run.status !== 0) throw new Error(`export-map a échoué (code ${run.status}) : ${(run.stderr || run.stdout).trim().split("\n").slice(-3).join(" | ")}`);
        // The extractor writes _export-map.seed-<n>.json; keep one report per map in shared realm folders.
        report = JSON.parse(await readFile(legacyReport, "utf8"));
        await writeFile(reportFile, JSON.stringify(report, null, 2));
        result.export = `ok (${report.summary.exportedObjects} objets, ${report.summary.failedObjects} échecs, ${report.seconds} s)`;
      }
      if (!report) throw new Error("aucun export disponible (relancer sans --skip-export)");
      const world = join(rawDir, report.world);
      if (!existsSync(world)) throw new Error(`monde introuvable : ${world}`);
      const buildKey = (await hashFiles([world])).slice(0, 16) + converterKey.slice(0, 16);
      const sceneFile = join(webRoot, map.id, `seed-${seed}`, "scene.json");
      const previous = existsSync(sceneFile) ? JSON.parse(await readFile(sceneFile, "utf8")) : null;
      if (args.force || previous?.source?.buildKey !== buildKey) {
        console.error(`${label}: conversion…`);
        const run = spawnSync(process.execPath, ["--max-old-space-size=8192", join(root, "scripts/maps/build-map.mjs"), "--map", map.id, "--seed", String(seed), "--world", world, "--out", webRoot, "--build-key", buildKey], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        if (run.status !== 0) throw new Error(`build-map a échoué : ${(run.stderr || "").trim().split("\n").slice(-3).join(" | ")}`);
        const scene = JSON.parse(await readFile(sceneFile, "utf8"));
        result.convert = `ok (${scene.counts.instances} instances, ${(scene.sizes.geometry / 1e6).toFixed(1)} Mo, ${scene.failures.length} échecs)`;
        result.changes = previous ? diffScenes(previous, scene) : ["nouvelle variante"];
      }
      if (withNav) {
        const collisionFile = join(collisionDir, `${map.id}.seed-${seed}.json`);
        if (!args["skip-export"] && (args.force || !existsSync(collisionFile))) {
          console.error(`${label}: collisions…`);
          await mkdir(collisionDir, { recursive: true });
          const run = spawnSync(extractor, ["export-collision", ...common, "--package", map.package, "--seed", String(seed), "--out", collisionFile], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
          if (run.status !== 0) throw new Error(`export-collision a échoué (code ${run.status}) : ${(run.stderr || run.stdout).trim().split("\n").slice(-3).join(" | ")}`);
        }
        if (!existsSync(collisionFile)) throw new Error("collisions absentes (relancer sans --skip-export)");
        const navKey = (await hashFiles([collisionFile, sceneFile])).slice(0, 16) + navEngineKey.slice(0, 16);
        const navFile = join(webRoot, map.id, `seed-${seed}`, "nav.json");
        const previousNav = existsSync(navFile) ? JSON.parse(await readFile(navFile, "utf8")) : null;
        if (args.force || previousNav?.source?.navKey !== navKey) {
          console.error(`${label}: navigation…`);
          const run = spawnSync(process.execPath, ["--max-old-space-size=8192", join(root, "scripts/maps/build-nav.mjs"), "--map", map.id, "--seed", String(seed), "--collision", collisionFile, "--raw", rawDir, "--out", webRoot, "--config", configDir, "--nav-key", navKey], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
          if (run.status !== 0) throw new Error(`build-nav a échoué : ${(run.stderr || "").trim().split("\n").slice(-3).join(" | ")}`);
          const nav = JSON.parse(await readFile(navFile, "utf8"));
          result.nav = `ok (${nav.stats.survivor.walkableArea} m² praticables, ${nav.counts.links} liens, ${nav.warnings.length} alertes)`;
        }
      }
    } catch (error) {
      result.error = error.message;
      console.error(`${label}: ÉCHEC ${error.message}`);
    }
    result.seconds = Math.round((Date.now() - begin) / 100) / 10;
    results.push(result);
  }
}

console.error("Manifeste…");
const manifest = await buildManifest({ root, out: manifestPath, webRoot, gameVersion });
const manifestChanges = diffManifests(previousManifest, manifest);
const reportDir = join(root, ".data/maps/reports");
await mkdir(reportDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const summary = { generatedAt: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), seeds, converterKey: converterKey.slice(0, 16), results, manifestChanges };
await writeFile(join(reportDir, `build-${stamp}.json`), JSON.stringify(summary, null, 2));
await writeFile(join(reportDir, `build-${stamp}.md`), renderReport(summary));
const failed = results.filter((result) => result.error);
console.error(`${results.length - failed.length}/${results.length} variantes à jour, ${failed.length} échec(s) en ${summary.seconds} s → .data/maps/reports/build-${stamp}.md`);
process.exitCode = failed.length ? 1 : 0;

function diffManifests(before, after) {
  const index = new Map(before.maps.map((map) => [map.id, map]));
  const changes = [];
  for (const map of after.maps) {
    const old = index.get(map.id);
    if (!old) { changes.push(`${map.id} : nouvelle map`); continue; }
    if (old.status !== map.status) changes.push(`${map.id} : ${old.status} → ${map.status}`);
    const seedsBefore = old.variants.map((variant) => variant.seed).join(",");
    const seedsAfter = map.variants.map((variant) => variant.seed).join(",");
    if (seedsBefore !== seedsAfter) changes.push(`${map.id} : variantes [${seedsBefore}] → [${seedsAfter}]`);
    index.delete(map.id);
  }
  for (const id of index.keys()) changes.push(`${id} : retirée du jeu`);
  return changes;
}

function renderReport(summary) {
  const lines = [`# Conversion des maps · ${summary.generatedAt.slice(0, 16).replace("T", " ")}`, "", `Graines : ${summary.seeds.join(", ")} · durée : ${summary.seconds} s · convertisseur ${summary.converterKey}`, "", "| Map | Graine | Export | Conversion | Navigation | Durée | Changements |", "| --- | --- | --- | --- | --- | --- | --- |"];
  for (const result of summary.results) lines.push(`| ${result.map} | ${result.seed} | ${result.error ? "**échec**" : result.export} | ${result.error ? result.error.replaceAll("|", "/") : result.convert} | ${result.error ? "—" : result.nav} | ${result.seconds} s | ${result.changes.join(" ; ") || "—"} |`);
  lines.push("", "## Manifeste", "", ...(summary.manifestChanges.length ? summary.manifestChanges.map((change) => `- ${change}`) : ["Aucun changement."]), "");
  return lines.join("\n");
}

async function hashFiles(files) {
  const hash = createHash("sha1");
  for (const file of files.sort()) {
    await new Promise((resolveHash, reject) => createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("end", resolveHash).on("error", reject));
  }
  return hash.digest("hex");
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}
