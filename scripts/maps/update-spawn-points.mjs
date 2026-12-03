/**
 * Adds the survivor / killer start locations (typed TileSpawnPoint components of the tiles) to the scenes that are
 * already converted, without converting them again: only `potential`, `categories` and `stats.potential` change.
 * The cache keys are refreshed so that build-all.mjs / build-analysis.mjs do not redo the variants for this change:
 *   - scene.source.buildKey: same world hash, new converter key (classify.mjs and spawn-points.mjs changed);
 *   - nav.json source.navKey and analysis.json navKey: same engine part, new collision + scene hash.
 *
 *   node scripts/maps/update-spawn-points.mjs [--maps Ind_CoalTower,…]
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { CATEGORIES } from "./lib/classify.mjs";
import { BlueprintLibrary, potentialSpawnPoints } from "./lib/spawn-points.mjs";
import { levelOf } from "./lib/stats.mjs";
import { readUsdaWorld } from "./lib/usda-scene.mjs";

const SPAWN_CATEGORIES = new Set(["survivorSpawn", "killerSpawn"]);
const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const args = parseArgs(process.argv.slice(2));
const webRoot = join(root, ".data/maps/web");
const rawRoot = join(root, ".data/maps/raw");
const collisionDir = join(root, ".data/maps/collision");
const selected = args.maps ? new Set(String(args.maps).split(",").map((id) => id.toLowerCase())) : null;

async function hashFiles(files) {
  const hash = createHash("sha1");
  for (const file of [...files].sort()) {
    await new Promise((done, reject) => createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("end", done).on("error", reject));
  }
  return hash.digest("hex");
}

const converterKey = await hashFiles([join(root, "scripts/maps/build-map.mjs"), ...(await readdir(join(root, "scripts/maps/lib"))).filter((file) => file.endsWith(".mjs")).map((file) => join(root, "scripts/maps/lib", file))]);
const library = await BlueprintLibrary.fromDirectory(...[join(rawRoot, "_tiles"), join(rawRoot, "_actors")].filter((directory) => existsSync(directory)));

/** Export reports (_export-map.<map>.seed-<n>.json) of every realm folder, by "<map>|<seed>". */
const reports = new Map();
for (const folder of await readdir(rawRoot, { withFileTypes: true })) {
  if (!folder.isDirectory()) continue;
  for (const file of await readdir(join(rawRoot, folder.name))) {
    const match = /^_export-map\.(.+)\.seed-(\d+)\.json$/.exec(file);
    if (match) { reports.set(`${match[1]}|${match[2]}`, join(rawRoot, folder.name, file)); continue; }
    // Older reports (_export-map.seed-<n>.json) name their map in "package" only.
    const legacy = /^_export-map\.seed-(\d+)\.json$/.exec(file);
    if (!legacy) continue;
    const mapId = JSON.parse(await readFile(join(rawRoot, folder.name, file), "utf8")).package?.split("/").at(-1);
    if (mapId && !reports.has(`${mapId}|${legacy[1]}`)) reports.set(`${mapId}|${legacy[1]}`, join(rawRoot, folder.name, file));
  }
}

let updated = 0;
const failures = [];
for (const map of await readdir(webRoot, { withFileTypes: true })) {
  if (!map.isDirectory() || map.name.startsWith("_") || (selected && !selected.has(map.name.toLowerCase()))) continue;
  for (const variant of await readdir(join(webRoot, map.name))) {
    const seed = /^seed-(\d+)$/.exec(variant)?.[1];
    const sceneFile = join(webRoot, map.name, variant, "scene.json");
    if (!seed || !existsSync(sceneFile)) continue;
    try {
      const scene = JSON.parse(await readFile(sceneFile, "utf8"));
      const reportFile = reports.get(`${map.name}|${seed}`);
      let worldFile = reportFile ? join(reportFile, "..", JSON.parse(await readFile(reportFile, "utf8")).world) : null;
      // Without a report, the scene names its world file (relative to a realm folder's DeadByDaylight directory).
      if (!worldFile && scene.source?.world) {
        for (const folder of await readdir(rawRoot)) {
          const candidate = [join(rawRoot, folder, "DeadByDaylight", scene.source.world), join(rawRoot, folder, "shared", "DeadByDaylight", scene.source.world)].find((path) => existsSync(path));
          if (candidate) { worldFile = candidate; break; }
        }
      }
      if (!worldFile || !existsSync(worldFile)) throw new Error(`monde introuvable${worldFile ? ` : ${worldFile}` : ""}`);
      const world = await readUsdaWorld(worldFile);
      const folder = worldFile.replaceAll("\\", "/").split("/").at(-2) ?? null;
      const { points } = await potentialSpawnPoints(library, world.tiles, [], { folder });
      const spawns = points.filter((point) => SPAWN_CATEGORIES.has(point.category)).map((point) => ({ ...point, level: levelOf(point.position[2], scene.levels) }));
      scene.potential = [...(scene.potential ?? []).filter((point) => !SPAWN_CATEGORIES.has(point.category)), ...spawns];
      scene.categories = CATEGORIES.map(({ id, label, color }) => ({ id, label, color }));
      if (scene.stats?.potential) {
        for (const id of SPAWN_CATEGORIES) {
          const count = spawns.filter((point) => point.category === id).length;
          if (count) { scene.stats.potential.counts[id] = count; scene.stats.potential.unused[id] = count; }
          else { delete scene.stats.potential.counts[id]; delete scene.stats.potential.unused[id]; }
        }
      }
      const worldHash = (await hashFiles([worldFile])).slice(0, 16);
      if (scene.source?.buildKey?.startsWith(worldHash)) scene.source.buildKey = worldHash + converterKey.slice(0, 16);
      await writeFile(sceneFile, `${JSON.stringify(scene)}\n`);

      // Navigation and analysis keys follow the scene file.
      const navFile = join(webRoot, map.name, variant, "nav.json");
      const collisionFile = join(collisionDir, `${map.name}.seed-${seed}.json`);
      if (existsSync(navFile) && existsSync(collisionFile)) {
        const nav = JSON.parse(await readFile(navFile, "utf8"));
        const previousKey = nav.source?.navKey;
        if (previousKey) {
          const navKey = (await hashFiles([collisionFile, sceneFile])).slice(0, 16) + previousKey.slice(16);
          nav.source.navKey = navKey;
          await writeFile(navFile, JSON.stringify(nav));
          const analysisFile = join(webRoot, map.name, variant, "analysis.json");
          if (existsSync(analysisFile)) {
            const analysis = JSON.parse(await readFile(analysisFile, "utf8"));
            if (analysis.navKey === previousKey) { analysis.navKey = navKey; await writeFile(analysisFile, JSON.stringify(analysis)); }
          }
        }
      }
      updated += 1;
      const survivors = spawns.filter((point) => point.category === "survivorSpawn").length;
      const killers = spawns.length - survivors;
      console.error(`${map.name} graine ${seed} : ${survivors} apparition(s) survivant, ${killers} apparition(s) tueur`);
    } catch (error) {
      failures.push(`${map.name} graine ${seed} : ${error instanceof Error ? error.message : String(error)}`);
      console.error(`ÉCHEC ${failures.at(-1)}`);
    }
  }
}
console.error(`${updated} scène(s) mise(s) à jour, ${failures.length} échec(s).`);
if (failures.length) process.exitCode = 1;
