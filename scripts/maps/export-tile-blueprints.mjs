#!/usr/bin/env node
/**
 * Exports (read-only, JSON) the Blueprints needed to place potential spawn points:
 *   1. every tile Blueprint (DeadByDaylight/Content/Blueprints/Tiles) → .data/maps/raw/_tiles
 *   2. the actor Blueprints they nest through ChildActorComponent (buildings, sub-scenes…), recursively
 *      → .data/maps/raw/_actors
 *
 *   node scripts/maps/export-tile-blueprints.mjs [--force] [--fmodel-data maps/.data] [--mappings <file.usmap>]
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** "/Game/Blueprints/X/BP_Y.0" → "DeadByDaylight/Content/Blueprints/X/BP_Y.uasset" (null outside /Game). */
export function packageOfClassPath(objectPath) {
  const match = /^\/Game\/(.+?)(?:\.\d+)?$/.exec(objectPath ?? "");
  return match ? `DeadByDaylight/Content/${match[1]}.uasset` : null;
}

/** Actor classes nested by a Blueprint export: child actors and the candidates of its actor spawners. */
export function childActorPackages(exports) {
  const packages = new Set();
  for (const entry of exports) {
    const paths = [];
    if (entry?.Type === "ChildActorComponent") paths.push(entry.Properties?.ChildActorClass?.ObjectPath);
    if (entry?.Type === "ActorSpawner") {
      for (const element of [...(entry.Properties?.ActivatedSceneElement ?? []), ...(entry.Properties?.DeactivatedSceneElement ?? [])]) {
        // "/Game/Blueprints/X/BP_Y.BP_Y_C" → "/Game/Blueprints/X/BP_Y"
        paths.push(element?.SceneElement?.AssetPathName?.replace(/\.[^./]+$/, ""));
      }
    }
    for (const path of paths) {
      const target = packageOfClassPath(path);
      if (target) packages.add(target);
    }
  }
  return packages;
}

export async function exportTileBlueprints({ extractor, common, force = false, log = console.error }) {
  const tiles = join(root, ".data/maps/raw/_tiles");
  const actors = join(root, ".data/maps/raw/_actors");
  // Some Blueprints reference packages that no longer exist in the game (the export report lists them): the
  // extractor then exits with 1, which is not an error as long as the report was written.
  const run = (parameters, out) => {
    const result = spawnSync(extractor, ["export", ...common, ...parameters], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0 && !existsSync(join(out, "_export-report.json"))) throw new Error(`dbd-extractor export a échoué (code ${result.status}).`);
  };
  if (force) { await rm(tiles, { recursive: true, force: true }); await rm(actors, { recursive: true, force: true }); }
  if (!existsSync(join(tiles, "_export-report.json"))) {
    log("Export des tuiles…");
    run(["--out", tiles, "--filter", "^DeadByDaylight/Content/Blueprints/Tiles/.*\\.uasset$"], tiles);
  }
  const done = new Set();
  const scanned = new Set();
  for (let round = 1; round <= 8; round += 1) {
    const wanted = new Set();
    for (const directory of [tiles, actors]) {
      if (!existsSync(directory)) continue;
      for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith("_")) continue;
        const file = join(entry.parentPath ?? entry.path, entry.name);
        const relative = file.slice(directory.length + 1).replaceAll("\\", "/").replace(/\.json$/, ".uasset");
        done.add(relative);
        if (scanned.has(file)) continue;
        scanned.add(file);
        for (const target of childActorPackages(JSON.parse(await readFile(file, "utf8")).flat())) wanted.add(target);
      }
    }
    const missing = [...wanted].filter((path) => !done.has(path));
    if (!missing.length) break;
    log(`Export des acteurs imbriqués (passe ${round}) : ${missing.length} Blueprints…`);
    await mkdir(actors, { recursive: true });
    const list = join(actors, `_paths-${round}.txt`);
    await writeFile(list, missing.join("\n"));
    run(["--out", actors, "--paths-file", list], actors);
    for (const path of missing) done.add(path);
  }
  return { tiles, actors };
}

if (process.argv[1]?.endsWith("export-tile-blueprints.mjs")) {
  const args = parseArgs(process.argv.slice(2));
  const extractor = join(root, ".data", "dbd-extractor-bin", process.platform === "win32" ? "dbd-extractor.exe" : "dbd-extractor");
  const common = ["--fmodel-data", args["fmodel-data"] ?? process.env.FMODEL_DATA_DIR ?? join(root, "maps", ".data"), "--mappings", args.mappings ?? join(root, ".data/mappings", "DBD-10.3.0_PTB.usmap")];
  const result = await exportTileBlueprints({ extractor, common, force: Boolean(args.force) });
  console.error(`→ ${result.tiles} · ${result.actors}`);
}
