/**
 * 2D plan: seed expansion, playable completion, sprite placement, composition, colours and view geometry, on a
 * synthetic plan; then consistency of every published plan (public/map-plans) with the runtime code.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  colorizePlan, completeGenerators, composeData, countCategories, DEFAULT_PLAN_STYLE, defaultRules, expandSeed, multiply, planImageSize, planPosition, planYaw,
  playabilityIssues, seedObjects, seedPoints, spriteTransform, type PlanFile, type PlanSeed,
} from "../src/services/map-plan/plan.js";
import { addLayout, areaMask, findPath, heatGrid, heatPixels, maskGrid, meanDistanceGrid, nearestDistances, pathLength, reachableCells, searchRoute, walkGrid } from "../src/services/map-plan/search.js";
import { distanceMetres, fitView, pick, rotateView, scaleBar, toPlan, toScreen, zoomAt, type PlanView } from "../src/services/map-plan/view.js";

const close = (actual: number, expected: number, epsilon = 1e-6) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≠ ${expected}`);

// Unreal 3×4 matrices (rows X, Y, Z axes then translation).
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const translate = (x: number, y: number, z = 0) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z];
// Yaw +90° in Unreal (X → Y): row X = (0, 1, 0), row Y = (−1, 0, 0).
const YAW_90 = [0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0];

function syntheticPlan(): PlanFile {
  return {
    schemaVersion: 1,
    mapId: "Test",
    build: "test",
    generatedAt: "2026-12-03",
    resolution: 10,
    bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100 },
    grid: { width: 1, height: 1, tileSize: 200 },
    atlas: { file: "atlas.png", width: 4, height: 2 },
    strings: ["Gen", "Spawner", "Swap"],
    matrices: [IDENTITY, translate(30, 40), translate(-50, 0), YAW_90, translate(0, 0, 400)],
    blueprints: [
      // 0: tile with a generator slot (child matrices are in the tile's frame), an empty spawner and a variation slot.
      { name: "BP_TL_Test_C", sprite: [0, 0, 2, 2, -10, 10], slots: [[0, 1, -1, [[1, 1]]], [1, 2, 1, []], [2, 0, -1, [[2, 0]]]], points: [["generator", 1, 1], ["generator", 2, 1], ["generator", 4, 1]] },
      { name: "BP_Generator_C", category: "generator", sprite: [2, 0, 1, 1, 0, 0] },
      { name: "BP_Hook_C", category: "hook" },
      { name: "BP_Basement_Hook_C", category: "hook" },
    ],
    tiles: [
      [0, 0, [], []],
      [0, 0, [[0, 0], [1, 1]], [[2, 3]]],
    ],
    quadrants: [],
    actors: [[3, 3]],
    seeds: [{ seed: 1, t: [0], a: [], g: 1 }, { seed: 2, t: [1], a: [0], g: 1, add: [[0, 0, 0]] }],
    summary: { seeds: 2, playableBefore: 0, playableAfter: 0, generators: {}, potential: {}, coverage: [], rules: defaultRules(null) },
    notice: "",
  };
}

const TRANSLATE_10 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
const YAW_90_4 = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

test("multiply : a puis b, comme les matrices Unreal (vecteurs lignes)", () => {
  // Translation (10, 0) then yaw 90°: (0, 10).
  const m = multiply(TRANSLATE_10, YAW_90_4);
  close(m[12]!, 0);
  close(m[13]!, 10);
  // Unreal yaw +90° (X → Y) is −90° in the plan frame (y flipped).
  close(planYaw(YAW_90_4), -Math.PI / 2);
  assert.deepEqual(planPosition([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]), [5, -6, 7]);
});

test("expandSeed : emplacements actifs, désactivés, variations et apparitions de tuile", () => {
  const plan = syntheticPlan();
  const visited = (seed: PlanSeed) => { const names: string[] = []; expandSeed(plan, seed, ({ blueprint }) => { names.push(plan.blueprints[blueprint]!.name); }); return names; };
  // Default: the generator child, the variation slot's own child (hook); the empty spawner stays empty.
  assert.deepEqual(visited(plan.seeds[0]!), ["BP_TL_Test_C", "BP_Generator_C", "BP_Hook_C"]);
  // Slot 0 off, slot 1 on (spawns its default actor: a generator), slot 2 swapped for the basement hook; plus the actor.
  assert.deepEqual(visited(plan.seeds[1]!), ["BP_TL_Test_C", "BP_Generator_C", "BP_Basement_Hook_C", "BP_Basement_Hook_C"]);
});

test("seedObjects : positions dans le repère du plan (y inversé) et générateurs ajoutés", () => {
  const plan = syntheticPlan();
  const [generator] = seedObjects(plan, plan.seeds[0]!).filter((object) => object.category === "generator");
  assert.deepEqual(generator!.position, [30, -40, 0]);
  const playable = seedObjects(plan, plan.seeds[1]!, { playable: true });
  assert.equal(playable.filter((object) => object.added).length, 1);
  assert.equal(seedObjects(plan, plan.seeds[1]!).filter((object) => object.added).length, 0);
});

test("countCategories : les crochets du sous-sol ne comptent pas dans la population de la map", () => {
  const plan = syntheticPlan();
  const counts = countCategories(seedObjects(plan, plan.seeds[1]!), plan);
  assert.equal(counts.hook, 2);
  assert.equal(counts.hookPopulation ?? 0, 0);
  assert.equal(countCategories(seedObjects(plan, plan.seeds[0]!), plan).hookPopulation, 1);
});

test("playabilityIssues : règles d'une partie standard", () => {
  const rules = defaultRules([7, 12]);
  const ok = { generator: 7, exitGate: 2, hatch: 1, hookPopulation: 9, hook: 14, totem: 5, basement: 1 };
  assert.deepEqual(playabilityIssues(ok, rules), []);
  assert.deepEqual(playabilityIssues({ ...ok, generator: 5, exitGate: 0, hookPopulation: 13 }, rules), ["generators", "exitGates", "hooks"]);
  assert.deepEqual(playabilityIssues({ ...ok, totem: 4, basement: 0, hatch: 0 }, rules), ["hatches", "totems", "basements"]);
});

test("completeGenerators : le point libre le plus éloigné d'abord, jamais sur un générateur existant", () => {
  const placed: Array<[number, number, number]> = [[0, 0, 0]];
  const candidates: Array<[number, number, number]> = [[50, 0, 0], [1000, 0, 0], [400, 0, 0], [-800, 0, 0]];
  assert.deepEqual(completeGenerators(placed, candidates, 3), [[1000, 0, 0], [-800, 0, 0]]);
  // Already enough: nothing added. Not enough candidates: as many as possible.
  assert.deepEqual(completeGenerators([[0, 0, 0], [1, 0, 0]], candidates, 2), []);
  assert.equal(completeGenerators(placed, candidates, 10).length, 3);
});

test("seedPoints : emplacements possibles d'une catégorie, dans le repère du plan", () => {
  const plan = syntheticPlan();
  assert.deepEqual(seedPoints(plan, plan.seeds[0]!, "generator"), [[30, -40, 0], [-50, -0, 0], [0, -0, 400]]);
});

test("spriteTransform : un pixel du sprite tombe à sa position du plan, avec rotation", () => {
  const plan = syntheticPlan();
  const sprite = [0, 0, 4, 4, -20, 15];
  for (const unreal of [[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 12, -7, 0, 1]]) {
    const [a, b, c, d, e, f] = spriteTransform(plan, sprite, unreal);
    for (const [i, j] of [[0, 0], [3, 1], [2, 3]]) {
      // Local plan point of the pixel, then Unreal local (x, −y), world Unreal, plan (x, −y), image pixel.
      const lx = sprite[4]! + i! * plan.resolution, ly = sprite[5]! - j! * plan.resolution;
      const ux = lx, uy = -ly;
      const wx = ux * unreal[0]! + uy * unreal[4]! + unreal[12]!;
      const wy = ux * unreal[1]! + uy * unreal[5]! + unreal[13]!;
      const u = (wx - plan.bounds.minX) / plan.resolution, v = (plan.bounds.maxY - -wy) / plan.resolution;
      close(a * i! + c * j! + e, u);
      close(b * i! + d * j! + f, v);
    }
  }
});

test("composeData : maximum par canal, pixels transparents ignorés", () => {
  const plan = syntheticPlan();
  // Atlas 4×2: tile sprite (2×2) at (0,0), generator sprite (1×1) at (2,0).
  const atlas = new Uint8ClampedArray(4 * 2 * 4);
  const set = (x: number, y: number, rgba: number[]) => atlas.set(rgba, (y * 4 + x) * 4);
  set(0, 0, [100, 0, 0, 255]); set(1, 0, [100, 10, 0, 255]); set(0, 1, [100, 0, 0, 255]); set(1, 1, [0, 0, 0, 0]);
  set(2, 0, [50, 60, 0, 255]);
  const { data, width, height } = composeData(plan, { data: atlas, width: 4 }, plan.seeds[0]!);
  assert.deepEqual({ width, height }, planImageSize(plan));
  const at = (x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  // Tile sprite origin (−10, 10) → image pixel (9, 9).
  assert.deepEqual(at(9, 9), [100, 0, 0, 255]);
  assert.deepEqual(at(10, 9), [100, 10, 0, 255]);
  assert.deepEqual(at(10, 10), [0, 0, 0, 0]);
  // Generator sprite at plan (30, −40) → pixel (13, 14): alone, its own values.
  assert.deepEqual(at(13, 14), [50, 60, 0, 255]);
  const colored = colorizePlan(data, width, height);
  assert.equal(colored[(10 * width + 10) * 4 + 3], 0);
  assert.equal(colored[(9 * width + 9) * 4 + 3], 255);
  // 120 cm obstacle → medium obstacle colour.
  assert.deepEqual([...colored.slice((14 * width + 13) * 4, (14 * width + 13) * 4 + 3)], [201, 164, 106]);
});

test("composeData : couleurs de la map, la surface la plus haute l'emporte", () => {
  // Two Blueprints drawn on the same image pixel (10, 9): A (data + colour) then B (colour only, no collision).
  const compose = (aData: number[], bHeight: number) => {
    const plan: PlanFile = { ...syntheticPlan(), atlas: { file: "atlas.png", width: 2, height: 1, colors: "colors.png" }, matrices: [IDENTITY, translate(0, 0, bHeight)],
      blueprints: [{ name: "BP_A_C", sprite: [0, 0, 1, 1, 0, 10] }, { name: "BP_B_C", sprite: [1, 0, 1, 1, 0, 10] }], tiles: [[0, 0, [], []], [1, 1, [], []]], actors: [], seeds: [{ seed: 1, t: [0, 1], a: [], g: 0 }] };
    const data = new Uint8ClampedArray([...aData, 0, 0, 0, 0]);
    const colors = new Uint8ClampedArray([0, 200, 0, 255, 200, 0, 0, 255]);
    const composed = composeData(plan, { data, width: 2, colors }, plan.seeds[0]!);
    const p = (9 * composed.width + 10) * 4;
    return { color: [...composed.colors!.slice(p, p + 4)], composed };
  };
  // Floor at 0 cm and B at the same height: the instance drawn last wins (children over their parent).
  assert.deepEqual(compose([100, 0, 0, 255], 0).color, [200, 0, 0, 255]);
  // A 2 m wall hides B lying on the ground…
  assert.deepEqual(compose([100, 100, 0, 255], 0).color, [0, 200, 0, 255]);
  // …but not B placed 5 m higher.
  assert.deepEqual(compose([100, 100, 0, 255], 500).color, [200, 0, 0, 255]);
  // Colouring: the material colour replaces the schematic palette (flat floor: no relief shading).
  const { composed } = compose([100, 0, 0, 255], 0);
  const p = (9 * composed.width + 10) * 4;
  assert.deepEqual([...colorizePlan(composed.data, composed.width, composed.height, undefined, composed.colors).slice(p, p + 3)], [200, 0, 0]);
  assert.notDeepEqual([...colorizePlan(composed.data, composed.width, composed.height, { ...DEFAULT_PLAN_STYLE, colors: false }, composed.colors).slice(p, p + 3)], [200, 0, 0]);
});

test("vue : plan ↔ écran, zoom autour d'un point, ajustement, échelle et sélection", () => {
  const frame = { resolution: 12.5, bounds: { minX: -1000, maxX: 1000, minY: -500, maxY: 500 } };
  const view = { scale: 2, x0: 30, y0: -10 };
  const [sx, sy] = toScreen(frame, view, 250, -125);
  const [x, y] = toPlan(frame, view, sx, sy);
  close(x, 250); close(y, -125);
  const zoomed = zoomAt(view, 1.5, sx, sy);
  const [zx, zy] = toScreen(frame, zoomed, 250, -125);
  close(zx, sx); close(zy, sy);
  const fit = fitView(160, 80, { width: 800, height: 600 }, 0);
  close(fit.scale, 5); close(fit.x0, 0); close(fit.y0, 100);
  const bar = scaleBar(frame, { scale: 1, x0: 0, y0: 0 }, 150);
  assert.equal(bar.metres, 20);
  close(bar.pixels, 160);
  const positions: Array<[number, number, number]> = [[0, 0, 0], [100, 0, 0]];
  const [px, py] = toScreen(frame, view, 100, 0);
  assert.equal(pick(frame, view, positions, px + 3, py, 10), 1);
  assert.equal(pick(frame, view, positions, px + 40, py, 10), -1);
  close(distanceMetres([0, 0, 0], [300, 400, 999]), 5);
});

test("vue : rotation de 90° à droite et à gauche autour du centre de l'écran", () => {
  // Image 200 × 100 pixels (r = 10 cm): x ∈ [−1000, 1000], y ∈ [−500, 500].
  const frame = { resolution: 10, bounds: { minX: -1000, maxX: 1000, minY: -500, maxY: 500 } };
  const base: PlanView = { scale: 2, x0: 10, y0: 20 };
  const right = rotateView(frame, base, 1, 400, 300);
  assert.equal(right.rotation, 1);
  // The point under the centre stays there.
  const centre = toPlan(frame, base, 400, 300);
  const [cx, cy] = toScreen(frame, right, centre[0], centre[1]);
  close(cx, 400); close(cy, 300);
  // North (+y in the plan, up on screen) points to the right after a quarter turn to the right.
  const [ax, ay] = toScreen(frame, right, 0, 0);
  const [nx, ny] = toScreen(frame, right, 0, 100);
  close(ny - ay, 0); assert.ok(nx > ax);
  // East (+x) points down.
  const [ex, ey] = toScreen(frame, right, 100, 0);
  close(ex - ax, 0); assert.ok(ey > ay);
  // Every rotation inverts exactly, and four turns (either way) give the starting view back.
  let view = base;
  for (const turns of [1, 1, -1, 1, 1, 1] as const) {
    view = rotateView(frame, view, turns, 400, 300);
    const [sx, sy] = toScreen(frame, view, 123, -321);
    const [x, y] = toPlan(frame, view, sx, sy);
    close(x, 123); close(y, -321);
  }
  const left = rotateView(frame, rotateView(frame, base, -1, 400, 300), 1, 400, 300);
  assert.equal(left.rotation, 0); close(left.x0, base.x0); close(left.y0, base.y0);
  // A quarter turn fits the image on its side.
  const fit = fitView(200, 100, { width: 800, height: 600 }, 0, 1);
  close(fit.scale, 3); close(fit.x0, 250); close(fit.y0, 0);
});

// Published plans: the issues stored by the build are the ones the viewer recomputes.
const published = existsSync("public/map-plans") ? readdirSync("public/map-plans").filter((id) => existsSync(join("public/map-plans", id, "plan.json"))) : [];
test("plans publiés : jouabilité recalculée identique à celle du build", { skip: published.length === 0 }, () => {
  for (const id of published) {
    const plan = JSON.parse(readFileSync(join("public/map-plans", id, "plan.json"), "utf8")) as PlanFile;
    assert.equal(plan.mapId, id);
    assert.equal(plan.seeds.length, plan.summary.seeds);
    for (const seed of plan.seeds.filter((_, index) => index % 100 === 0)) {
      const counts = countCategories(seedObjects(plan, seed, { playable: true }), plan);
      assert.deepEqual(playabilityIssues(counts, plan.summary.rules), [...(seed.issues ?? [])], `${id} graine ${seed.seed}`);
      assert.equal(seedObjects(plan, seed).filter((object) => object.category === "generator").length, seed.g, `${id} graine ${seed.seed} : générateurs placés`);
    }
  }
});

test("heat map peaks on the most frequent location", () => {
  const bounds = { minX: -2000, maxX: 2000, minY: -2000, maxY: 2000 };
  const grid = heatGrid(bounds, [{ p: [1000, 1000, 0], f: 0.8 }, { p: [-1000, -1000, 0], f: 0.2 }, { p: [0, 0, 0], f: 0 }]);
  assert.equal(grid.width, 40);
  let best = 0;
  for (let index = 1; index < grid.values.length; index += 1) if (grid.values[index]! > grid.values[best]!) best = index;
  // Cell of (1000, 1000): i = 30, j = 10.
  assert.ok(Math.abs((best % grid.width) - 30) <= 1 && Math.abs(Math.floor(best / grid.width) - 10) <= 1, `hottest cell ${best % grid.width},${Math.floor(best / grid.width)}`);
  const pixels = heatPixels(grid);
  assert.ok(pixels[best * 4 + 3]! > 150, "the hottest cell is opaque");
  assert.equal(pixels[(39 * grid.width) * 4 + 3], 0, "a far corner stays transparent");
});

test("search route visits the likely zones first and covers the target", () => {
  const points = [
    { p: [0, 0, 0] as const, f: 0.5 }, { p: [500, 0, 0] as const, f: 0.1 },
    { p: [5000, 0, 0] as const, f: 0.3 }, { p: [-6000, 0, 0] as const, f: 0.1 }, { p: [9000, 0, 0] as const, f: 0 },
  ];
  const stops = searchRoute(points, 1000);
  assert.deepEqual(stops[0]!.p, [0, 0, 0], "first stop on the most likely zone");
  assert.ok(Math.abs(stops[0]!.cumulative - 0.6) < 1e-9, "the first stop covers its neighbour within reach");
  assert.deepEqual(stops[1]!.p, [5000, 0, 0]);
  assert.ok(stops.at(-1)!.cumulative >= 0.95);
  for (let index = 1; index < stops.length; index += 1) assert.ok(stops[index]!.cumulative > stops[index - 1]!.cumulative);
  assert.ok(!stops.some((stop) => stop.p[0] === 9000), "a location never used is not a stop");
});

test("walking path goes around a wall", () => {
  // 40 × 40 pixels of 12.5 cm, a wall across the middle with a gap at the bottom.
  const size = 40;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const p = (y * size + x) * 4;
    data[p] = 100; data[p + 3] = 255;
    if (x >= 18 && x < 22 && y < 32) data[p + 1] = 100; // 200 cm high
  }
  const grid = walkGrid(data, size, size, [0, 0, size, size]);
  const bounds = { minX: 0, maxX: 500, minY: 0, maxY: 500 };
  const path = findPath(grid, bounds, 12.5, [50, 450], [450, 450]);
  assert.ok(path, "a path exists");
  assert.ok(Math.min(...path!.map(([, y]) => y)) < 100, "the path goes down to the gap");
  assert.ok(pathLength(path!) > 800);
  const closed = walkGrid(data.map((value, index) => (index % 4 === 1 && Math.floor(index / 4) % size >= 18 && Math.floor(index / 4) % size < 22 ? 100 : value)), size, size, [0, 0, size, size]);
  assert.equal(findPath(closed, bounds, 12.5, [50, 450], [450, 450]), null, "no path through a full wall");
});

test("every published plan gets a hatch route", () => {
  const dir = join(process.cwd(), "public/map-plans");
  if (!existsSync(dir)) return;
  for (const id of readdirSync(dir)) {
    const plan = JSON.parse(readFileSync(join(dir, id, "plan.json"), "utf8")) as PlanFile;
    const hatch = plan.summary.potential.hatch ?? [];
    if (!hatch.some((point) => point.f > 0)) continue;
    const stops = searchRoute(hatch, 1600);
    assert.ok(stops.length > 0 && stops.length <= 24, `${id}: ${stops.length} stops`);
    assert.ok(stops.at(-1)!.cumulative >= 0.6, `${id}: coverage ${stops.at(-1)!.cumulative}`);
  }
});

test("mean distance to the nearest hook, restricted to the playable area", () => {
  const bounds = { minX: 0, maxX: 2000, minY: 0, maxY: 2000 };
  const area = areaMask(bounds, [[1000, 1000]], 200, 5000);
  const field = nearestDistances(bounds, 200, area);
  addLayout(field, bounds, [[100, 1900]]);
  addLayout(field, bounds, [[1900, 1900]]);
  const grid = meanDistanceGrid(field);
  assert.equal(field.layouts, 2);
  // Bottom-centre cell (x 1100, y 100): far from both top corners; top-centre cell (x 1100, y 1900): closer.
  assert.ok(grid.values[9 * grid.width + 5]! > grid.values[0 * grid.width + 5]!);
  assert.equal(grid.max, Math.max(...grid.values));
  // Playable area: a closed room in the left half of a 160 × 160 px (12.5 cm) image, void elsewhere.
  const size = 160;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < 80; x += 1) {
    const p = (y * size + x) * 4;
    data[p] = 100; data[p + 3] = 255;
    if (x >= 76) data[p + 1] = 100;
  }
  const floor = walkGrid(data, size, size, [0, 0, size, size], 4, true);
  const reachable = reachableCells(floor, bounds, 12.5, [[500, 1000]]);
  const masked = maskGrid(grid, floor, reachable, 4);
  assert.ok(masked.values[9 * grid.width + 2]! > 0, "inside the room");
  assert.equal(masked.values[9 * grid.width + 7], 0, "beyond the wall");
  assert.ok(masked.max <= grid.max);
  // Without the floor requirement, the void counts as walkable.
  assert.ok(reachableCells(walkGrid(data, size, size, [0, 0, size, size]), bounds, 12.5, [[1500, 1000]]).some(Boolean));
});
