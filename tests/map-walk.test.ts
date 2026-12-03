/**
 * Walk mode of the viewer on the navigation grid (known scenes) and the « playable version » of a variant.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { addMesh, boxMesh, TriangleSoup } from "../src/services/map-analysis/collision-geometry.js";
import { SURFACE_WALKABLE, type GridSpec } from "../src/services/map-analysis/heightfield.js";
import type { AgentShape, NavGraph } from "../src/services/map-analysis/nav-graph.js";
import { buildGraph } from "../src/services/map-analysis/navmesh.js";
import type { WalkLayerData } from "../src/services/map-analysis/operations.js";
import { defaultScenario, playableGeneratorAdditions } from "../src/services/map-analysis/scenario.js";
import { Walker, type WalkState } from "../src/services/map-analysis/walker.js";

const SURVIVOR: AgentShape = { radius: 45, height: 160, stepHeight: 45 };
const SLOPE = Math.cos(44.765 * Math.PI / 180);
const GRAVITY = 980;

function box(soup: TriangleSoup, min: [number, number, number], max: [number, number, number], walkable = false): void {
  const mesh = boxMesh((max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2);
  const centre = [(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  addMesh(soup, mesh.positions, mesh.indices, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, centre[0]!, centre[1]!, centre[2]!, 1], walkable ? SURFACE_WALKABLE : 0);
}

function ground(size = 1000): { soup: TriangleSoup; spec: GridSpec } {
  const soup = new TriangleSoup();
  box(soup, [-size, -size, -20], [size, size, 0], true);
  return { soup, spec: { originX: -size, originY: -size, width: (size * 2) / 20, height: (size * 2) / 20, cellSize: 20 } };
}

function layer(graph: NavGraph): WalkLayerData {
  return { spec: graph.spec, agent: graph.agent, columnStart: graph.spans.columnStart, floor: graph.spans.floor, ceiling: graph.spans.ceiling, walkable: graph.walkable, playable: null };
}

/** Walks with a constant velocity (cm/s) for `seconds`, at 60 frames per second. */
function walk(walker: Walker, state: WalkState, vx: number, vy: number, seconds: number): void {
  for (let frame = 0; frame < Math.round(seconds * 60); frame += 1) walker.update(state, vx, vy, 1 / 60);
}

test("marche en terrain ouvert : la distance parcourue suit la vitesse", () => {
  const { soup, spec } = ground();
  const walker = new Walker(layer(buildGraph(soup, spec, SURVIVOR, SLOPE)), GRAVITY, () => null);
  const state = walker.place(-500, 10, 0)!;
  const start = state.x;
  walk(walker, state, 400, 0, 1);
  assert.ok(Math.abs(state.x - start - 400) < 2, `parcouru ${state.x - start}`);
  assert.equal(state.falling, false);
});

test("mur : la capsule s'arrête à son rayon du mur et glisse le long", () => {
  const { soup, spec } = ground();
  box(soup, [0, -800, 0], [40, 800, 300]);
  const walker = new Walker(layer(buildGraph(soup, spec, SURVIVOR, SLOPE)), GRAVITY, () => null);
  const state = walker.place(-300, 0, 0)!;
  walk(walker, state, 400, 0, 2);
  assert.ok(state.x < 0 - SURVIVOR.radius + 21 && state.x > -120, `arrêt à x = ${state.x}`);
  // Diagonal input against the wall: slides along it.
  const y = state.y;
  walk(walker, state, 300, 300, 1);
  assert.ok(state.y - y > 200, `glissement ${state.y - y}`);
});

test("embrasure sans collision : traversée dans les deux sens", () => {
  const { soup, spec } = ground();
  // Wall with a 160 cm opening between y = −80 and y = 80.
  box(soup, [0, -800, 0], [30, -80, 300]);
  box(soup, [0, 80, 0], [30, 800, 300]);
  const walker = new Walker(layer(buildGraph(soup, spec, SURVIVOR, SLOPE)), GRAVITY, () => null);
  const state = walker.place(-300, 0, 0)!;
  walk(walker, state, 400, 0, 1.5);
  assert.ok(state.x > 200, `aller : x = ${state.x}`);
  walk(walker, state, -400, 0, 1.5);
  assert.ok(state.x < -200, `retour : x = ${state.x}`);
});

test("marche et rebord : on monte une marche, on tombe d'un toit avec un titubement", () => {
  const { soup, spec } = ground();
  box(soup, [200, -100, 0], [400, 100, 30], true);
  box(soup, [-600, -200, 0], [-300, 200, 300], true);
  const staggers: number[] = [];
  const walker = new Walker(layer(buildGraph(soup, spec, SURVIVOR, SLOPE)), GRAVITY, (height) => { staggers.push(height); return height >= 125 ? { duration: 1, stopFraction: 0.25, timeLost: 0.625 } : null; });
  const state = walker.place(0, 0, 0)!;
  walk(walker, state, 400, 0, 0.75);
  assert.ok(Math.abs(state.z - 30) < 1, `sur la marche : z = ${state.z}`);
  // On the roof (3 m), walking off its edge: fall, landing, stagger.
  const roof = walker.place(-450, 0, 300)!;
  assert.ok(Math.abs(roof.z - 300) < 1);
  walk(walker, roof, 400, 0, 0.45);
  assert.equal(roof.falling, true, "chute en cours");
  // Fall of 3 m: about 0.8 s at the registry gravity; stop the input at the landing.
  for (let frame = 0; frame < 90 && roof.falling; frame += 1) walker.update(roof, 400, 0, 1 / 60);
  assert.equal(roof.falling, false);
  assert.ok(Math.abs(roof.z) < 1, `au sol : z = ${roof.z}`);
  assert.ok(staggers.some((height) => height > 280), `hauteur de chute ${staggers}`);
  assert.ok(roof.stagger > 0, "titubement");
  // Stagger: stopped during the first quarter.
  const x = roof.x;
  walker.update(roof, 400, 0, 0.1);
  assert.ok(Math.abs(roof.x - x) < 1e-6, "immobile au début du titubement");
});

test("obstacle dynamique et franchissement : la palette tombée bloque, le saut traverse", () => {
  const { soup, spec } = ground();
  // Wall with a window gap (closed by a low sill the capsule cannot step over).
  box(soup, [0, -800, 0], [30, -60, 300]);
  box(soup, [0, 60, 0], [30, 800, 300]);
  box(soup, [0, -60, 0], [30, 60, 90]);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const walker = new Walker(layer(graph), GRAVITY, () => null);
  const before = walker.place(-120, 0, 0)!;
  const after = walker.place(150, 0, 0)!;
  walker.interactions = [{ objectId: "obj-1", category: "vault", kind: "vault", label: "Sauter par la fenêtre", from: before.node, to: after.node, duration: 0.5, result: null }];
  const state = walker.place(-120, 0, 0)!;
  walk(walker, state, 400, 0, 1);
  assert.ok(state.x < 0, "le rebord bloque la marche");
  const found = walker.nearby(state, 1, 0);
  assert.ok(found, "saut proposé face à la fenêtre");
  assert.equal(walker.nearby(state, -1, 0), null, "pas de saut dos à la fenêtre");
  walker.start(state, found.interaction, found.target);
  walk(walker, state, 0, 0, 0.6);
  assert.equal(state.action, null);
  assert.ok(state.x > 100, `de l'autre côté : x = ${state.x}`);
  // A blocked node (dropped pallet footprint) stops the walk in open ground.
  const open = new Walker(layer(buildGraph(ground().soup, spec, SURVIVOR, SLOPE)), GRAVITY, () => null);
  const walking = open.place(-300, 0, 0)!;
  for (let node = 0; node < open.layer.floor.length; node += 1) {
    const [x] = open.nodePoint(node);
    if (x > -20 && x < 20) open.blocked[node] = 1;
  }
  walk(open, walking, 400, 0, 2);
  assert.ok(walking.x < -20, `arrêt devant l'obstacle : x = ${walking.x}`);
});

test("version jouable : les générateurs manquants sont ajoutés sur les emplacements les plus éloignés", () => {
  const objects = [{ id: "g1", category: "generator", position: [0, 0, 0] }, { id: "g2", category: "generator", position: [1000, 0, 0] }];
  const potential = [
    { category: "generator", position: [0, 0, 0], realized: 0 },
    { category: "generator", position: [100, 0, 0], realized: null },
    { category: "generator", position: [500, 2000, 0], realized: null },
    { category: "generator", position: [500, -2000, 0], realized: null },
    { category: "hook", position: [3000, 3000, 0], realized: null },
  ];
  const scenario = defaultScenario("Test", 1);
  assert.deepEqual(playableGeneratorAdditions(objects, potential, scenario, 4), [2, 3]);
  assert.deepEqual(playableGeneratorAdditions(objects, potential, { ...scenario, addedPotential: [2, 3] }, 4), [], "déjà complet");
  // A generator set as absent is replaced too.
  assert.equal(playableGeneratorAdditions(objects, potential, { ...scenario, objects: { g2: "absent" } }, 4).length, 3);
});
