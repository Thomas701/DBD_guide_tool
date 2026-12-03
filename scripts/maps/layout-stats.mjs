/**
 * Statistics over many generated configurations of a map (light layouts from `dbd-extractor export-layout`):
 * stable vs variable features, distances, generator clusters, hook coverage, tile frequencies.
 *
 *   node scripts/maps/layout-stats.mjs --map Ind_CoalTower [--seeds 1-30] [--skip-export]
 *
 * Writes .data/maps/web/<Map>/layouts.json (numbers and tile names only, read by the « Comparaison des graines » tool).
 * Distances are straight lines (no navigation is built for these configurations). The frequencies are those of
 * CUE4Parse's implementation of the generator, NOT official Dead by Daylight probabilities: its fidelity is not
 * demonstrated (some maps get fewer than 7 generators, see docs/maps/README.md).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { categoryOf } from "./build-plan.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// The real gate is the "Escape" actor; the "ExitGate" class is the building around it (same rule as the plan).
export { categoryOf };

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const spread = (values) => {
  const average = mean(values);
  if (average === null) return { mean: null, min: null, max: null, std: null };
  const std = Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
  return { mean: average, min: Math.min(...values), max: Math.max(...values), std };
};

/** Metrics of one configuration (scene frame: Y mirrored like the USD export). */
export function configurationMetrics(layout, cell = 1600) {
  const objects = layout.actors.map((actor) => ({ category: categoryOf(actor.cls), position: [actor.p[0], -actor.p[1], actor.p[2]] })).filter((object) => object.category);
  // Same actor placed twice at the same spot (editor visual + spawned actor) counts once.
  const unique = [];
  for (const object of objects) if (!unique.some((other) => other.category === object.category && Math.hypot(other.position[0] - object.position[0], other.position[1] - object.position[1]) < 30)) unique.push(object);
  const counts = {};
  for (const object of unique) counts[object.category] = (counts[object.category] ?? 0) + 1;
  const gens = unique.filter((object) => object.category === "generator").map((object) => object.position);
  const hooks = unique.filter((object) => object.category === "hook").map((object) => object.position);
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) / 100;
  const pairs = [];
  for (let a = 0; a < gens.length; a += 1) for (let b = a + 1; b < gens.length; b += 1) pairs.push(distance(gens[a], gens[b]));
  const triples = [];
  for (let a = 0; a < gens.length; a += 1) for (let b = a + 1; b < gens.length; b += 1) for (let c = b + 1; c < gens.length; c += 1) {
    triples.push({ perimeter: distance(gens[a], gens[b]) + distance(gens[b], gens[c]) + distance(gens[c], gens[a]), centre: [(gens[a][0] + gens[b][0] + gens[c][0]) / 3, (gens[a][1] + gens[b][1] + gens[c][1]) / 3] });
  }
  triples.sort((a, b) => a.perimeter - b.perimeter);
  // Hook coverage: mean distance from tile centres to the nearest hook.
  const tileCentres = layout.tiles.map((tile) => [tile.x, -tile.y]);
  const hookDistance = tileCentres.length && hooks.length ? mean(tileCentres.map((centre) => Math.min(...hooks.map((hook) => distance(centre, hook))))) : null;
  return {
    seed: layout.seed,
    counts,
    generators: gens.length,
    meanGeneratorDistance: mean(pairs),
    tightestTriple: triples[0]?.perimeter ?? null,
    tightestTripleCell: triples[0] ? [Math.floor(triples[0].centre[0] / cell), Math.floor(triples[0].centre[1] / cell)] : null,
    meanHookDistance: hookDistance,
    tiles: layout.tiles.map((tile) => tile.name.replace(/^Tile_\d+_\d+_/, "")),
  };
}

export function aggregate(configurations) {
  const n = configurations.length;
  const metric = (key) => spread(configurations.map((item) => item[key]).filter((value) => typeof value === "number"));
  const categories = [...new Set(configurations.flatMap((item) => Object.keys(item.counts)))].sort();
  const tileFrequency = new Map();
  for (const item of configurations) for (const name of new Set(item.tiles)) tileFrequency.set(name, (tileFrequency.get(name) ?? 0) + 1);
  const tiles = [...tileFrequency.entries()].map(([name, count]) => ({ name, share: count / n })).sort((a, b) => b.share - a.share);
  const cells = new Map();
  for (const item of configurations) if (item.tightestTripleCell) { const key = item.tightestTripleCell.join(","); cells.set(key, (cells.get(key) ?? 0) + 1); }
  return {
    configurations: n,
    counts: Object.fromEntries(categories.map((category) => [category, spread(configurations.map((item) => item.counts[category] ?? 0))])),
    meanGeneratorDistance: metric("meanGeneratorDistance"),
    tightestTriple: metric("tightestTriple"),
    meanHookDistance: metric("meanHookDistance"),
    stableTiles: tiles.filter((tile) => tile.share >= 0.9),
    variableTiles: tiles.filter((tile) => tile.share < 0.9 && tile.share >= 0.1),
    rareTiles: tiles.filter((tile) => tile.share < 0.1),
    clusterCells: [...cells.entries()].map(([key, count]) => ({ cell: key.split(",").map(Number), share: count / n })).sort((a, b) => b.share - a.share).slice(0, 8),
    generatorIssues: configurations.filter((item) => item.generators !== 7).length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.map) { console.error("usage: node scripts/maps/layout-stats.mjs --map <id> [--seeds 1-30] [--skip-export]"); process.exit(2); }
  const manifest = JSON.parse(await readFile(join(root, "src/data/generated/maps-manifest.json"), "utf8"));
  const map = manifest.maps.find((item) => item.id === args.map);
  if (!map?.package) { console.error(`Map inconnue : ${args.map}`); process.exit(2); }
  const raw = join(root, ".data/maps/layouts", `${map.id}.json`);
  if (!args["skip-export"] || !existsSync(raw)) {
    const extractor = join(root, ".data", "dbd-extractor-bin", process.platform === "win32" ? "dbd-extractor.exe" : "dbd-extractor");
    const fmodelData = args["fmodel-data"] ?? process.env.FMODEL_DATA_DIR ?? join(root, "maps", ".data");
    const mappings = args.mappings ?? join(root, ".data/mappings", "DBD-10.3.0_PTB.usmap");
    await mkdir(dirname(raw), { recursive: true });
    const run = spawnSync(extractor, ["export-layout", "--fmodel-data", fmodelData, "--mappings", mappings, "--package", map.package, "--seeds", String(args.seeds ?? "1-30"), "--out", raw], { stdio: ["ignore", "inherit", "inherit"] });
    if (run.status !== 0) process.exit(run.status ?? 1);
  }
  const data = JSON.parse(await readFile(raw, "utf8"));
  const configurations = data.layouts.map((layout) => configurationMetrics(layout));
  const summary = aggregate(configurations);
  const out = join(root, ".data/maps/web", map.id, "layouts.json");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({
    mapId: map.id, generatedAt: new Date().toISOString(), seeds: configurations.map((item) => item.seed), build: data.build,
    warning: "Fréquences du générateur de CUE4Parse sur ces graines : ce ne sont pas des probabilités officielles de Dead by Daylight (fidélité non démontrée).",
    distances: "Distances à vol d'oiseau en mètres (pas de navigation pour ces configurations).",
    summary, configurations: configurations.map(({ tiles, ...rest }) => ({ ...rest, tileCount: tiles.length })),
  }));
  console.error(`${map.id} : ${configurations.length} configurations → ${out}`);
}
