/**
 * Navigation engine on synthetic scenes whose answers are known in advance (distances in cm, times in s).
 * Scene frame: X/Y horizontal, Z up. Boxes are given by their min/max corners in that frame.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { addMesh, boxMesh, TriangleSoup } from "../src/services/map-analysis/collision-geometry.js";
import type { GridSpec } from "../src/services/map-analysis/heightfield.js";
import { SURFACE_WALKABLE } from "../src/services/map-analysis/heightfield.js";
import { decodeNavLayers, encodeNavLayers } from "../src/services/map-analysis/nav-format.js";
import { buildNavGraph, nearestWalkable, nodeAt, type AgentShape } from "../src/services/map-analysis/nav-graph.js";
import { buildGraph, buildOpenSpans } from "../src/services/map-analysis/navmesh.js";
import { findPath, search, tracePath, type SearchLink } from "../src/services/map-analysis/pathfinding.js";
import { killerAgent, survivorAgent, survivorLandingCost, walkableSlopeCos } from "../src/services/map-analysis/profiles.js";

const SURVIVOR: AgentShape = { radius: 45, height: 160, stepHeight: 45 };
const KILLER: AgentShape = { radius: 50, height: 206, stepHeight: 45 };
const SLOPE = Math.cos(44.765 * Math.PI / 180);
const SPEED = 400;
const COSTS = { speed: SPEED, dropCost: null };

/** Adds an axis-aligned box given in scene coordinates (the Unreal Y axis is mirrored by addMesh). */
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

function node(graph: ReturnType<typeof buildGraph>, x: number, y: number, z = 0): number {
  const found = nearestWalkable(graph, x, y, z, 100);
  assert.notEqual(found, -1, `aucun nœud praticable près de (${x}, ${y}, ${z})`);
  return found;
}

test("terrain ouvert : distance parcourable = distance à vol d'oiseau, temps = distance / vitesse", () => {
  const { soup, spec } = ground();
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const straight = findPath(graph, node(graph, -500, 10), node(graph, 500, 10), { costs: COSTS })!;
  assert.ok(Math.abs(straight.horizontal - 1000) < 1, `ligne droite ${straight.horizontal}`);
  assert.ok(Math.abs(straight.time - 1000 / SPEED) < 0.01);
  const diagonal = findPath(graph, node(graph, -500, -500), node(graph, 500, 500), { costs: COSTS })!;
  assert.ok(Math.abs(diagonal.horizontal - 1000 * Math.SQRT2) < 1, `diagonale lissée ${diagonal.horizontal}`);
  // Direction between two grid angles: the graph overestimates by at most 2.7 %, the smoothed path not at all.
  const from = node(graph, -500, -200);
  const to = node(graph, 500, 230);
  const oblique = findPath(graph, from, to, { costs: COSTS })!;
  // Exact distance between the two cell centres.
  const exact = Math.hypot(oblique.points.at(-1)!.x - oblique.points[0]!.x, oblique.points.at(-1)!.y - oblique.points[0]!.y);
  assert.ok(oblique.searchTime * SPEED <= exact * 1.027 + 1, `coût du graphe ${oblique.searchTime * SPEED} > ${exact * 1.027}`);
  assert.ok(Math.abs(oblique.horizontal - exact) < 2, `oblique lissée ${oblique.horizontal} vs ${exact}`);
});

test("deux points séparés par un mur : le chemin contourne l'extrémité du mur sans le traverser", () => {
  const { soup, spec } = ground();
  box(soup, [-10, -1000, 0], [10, 600, 300]);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const path = findPath(graph, node(graph, -500, 0), node(graph, 500, 0), { costs: COSTS })!;
  // Shortest path around the wall end (corner + capsule radius): 2·√(445² + 645²) + 110 ≈ 1677 cm.
  const expected = 2 * Math.hypot(500 - 55, 645) + 110;
  assert.ok(Math.abs(path.horizontal - expected) < 60, `${path.horizontal} vs ${expected}`);
  for (let index = 1; index < path.points.length; index += 1) {
    const a = path.points[index - 1]!;
    const b = path.points[index]!;
    if (Math.sign(a.x) !== Math.sign(b.x)) {
      const t = a.x / (a.x - b.x);
      assert.ok(a.y + (b.y - a.y) * t > 600, "le chemin traverse le mur");
    }
  }
});

test("zone inaccessible : un mur fermé rend la destination injoignable", () => {
  const { soup, spec } = ground();
  box(soup, [-10, -1000, 0], [10, 1000, 300]);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  assert.equal(findPath(graph, node(graph, -500, 0), node(graph, 500, 0), { costs: COSTS }), null);
  assert.notEqual(graph.component[node(graph, -500, 0)], graph.component[node(graph, 500, 0)]);
});

test("passage étroit : 80 cm bloque les deux rôles, 160 cm laisse passer survivant et tueur", () => {
  for (const [gap, survivorPasses, killerPasses] of [[80, false, false], [160, true, true]] as const) {
    const { soup, spec } = ground();
    box(soup, [-10, -1000, 0], [10, -gap / 2, 300]);
    box(soup, [-10, gap / 2, 0], [10, 1000, 300]);
    for (const [agent, passes] of [[SURVIVOR, survivorPasses], [KILLER, killerPasses]] as const) {
      const graph = buildGraph(soup, spec, agent, SLOPE);
      const path = findPath(graph, node(graph, -500, 0), node(graph, 500, 0), { costs: COSTS });
      assert.equal(path !== null, passes, `ouverture ${gap} cm, rayon ${agent.radius}`);
    }
  }
});

test("plafond bas (180 cm) : le survivant (160 cm) passe, le tueur (206 cm) non", () => {
  const { soup, spec } = ground();
  box(soup, [-10, -1000, 0], [10, -100, 400]);
  box(soup, [-10, 100, 0], [10, 1000, 400]);
  box(soup, [-200, -100, 180], [200, 100, 400]);
  const survivor = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const killer = buildGraph(soup, spec, KILLER, SLOPE);
  assert.ok(findPath(survivor, node(survivor, -500, 0), node(survivor, 500, 0), { costs: COSTS }));
  assert.equal(findPath(killer, node(killer, -500, 0), node(killer, 500, 0), { costs: COSTS }), null);
});

test("étage : escalier praticable pour monter, chute à sens unique pour descendre", () => {
  const { soup, spec } = ground();
  // Platform 300 cm high (x 200..800), stairs of ten 30 cm steps along −X.
  box(soup, [200, -300, 0], [800, 300, 300], true);
  for (let step = 0; step < 10; step += 1) box(soup, [200 - (step + 1) * 40, -100, 0], [200 - step * 40, 100, 300 - step * 30], true);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  // Far from the stairs (x < 200, |y| < 100): climbing needs a long detour, jumping off the edge is short.
  const top = node(graph, 700, 250, 300);
  const bottom = node(graph, 900, 250, 0);
  assert.ok(Math.abs(graph.spans.floor[top]! - 300) < 1, "nœud sur la plateforme");
  const costs = { speed: SPEED, dropCost: survivorLandingCost };
  const up = findPath(graph, bottom, top, { costs })!;
  assert.ok(up, "montée par l'escalier");
  assert.ok(!up.edges.some((edge) => edge.kind === "drop"));
  // The climb goes round the platform to the stairs: much longer than the 2 m between the points.
  assert.ok(up.horizontal > 1500, `montée ${up.horizontal}`);
  assert.ok(up.points.some((point) => point.x < 200 && point.z > 30 && point.z < 290) || up.points.some((point) => point.x < 0), "passage par l'escalier");
  const down = findPath(graph, top, bottom, { costs })!;
  assert.ok(down.edges.some((edge) => edge.kind === "drop"), "descente par une chute");
  // Without drops the descent must use the stairs; with drops it is faster.
  const downStairs = findPath(graph, top, bottom, { costs: { speed: SPEED, dropCost: null } })!;
  assert.ok(down.time < downStairs.time);
  assert.ok(graph.drops.every((drop) => drop.height > 45));
});

test("chute : coût d'atterrissage du survivant d'après les courbes du jeu", () => {
  assert.equal(survivorLandingCost(100), 0);
  // 3 m: stagger 0.5 + (300 − 125)/(500 − 125) × 1.5 = 1.2 s, of which 62.5 % is lost.
  assert.ok(Math.abs(survivorLandingCost(300) - 1.2 * 0.625) < 0.01);
  assert.ok(Math.abs(survivorLandingCost(800) - 2 * 0.625) < 0.01);
});

test("surface non praticable : le dessus d'une caisse « Structure » n'est pas un sol", () => {
  const { soup, spec } = ground();
  box(soup, [-100, -100, 0], [100, 100, 100], false);
  box(soup, [300, -100, 0], [500, 100, 100], true);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const onCrate = nodeAt(graph, 0, 0, 100);
  assert.ok(onCrate === -1 || graph.spans.floor[onCrate]! < 50, "pas de sol sur la caisse non praticable");
  const onWalkable = nodeAt(graph, 400, 0, 100);
  assert.ok(Math.abs(graph.spans.floor[onWalkable]! - 100) < 1, "sol sur la caisse praticable");
});

test("fenêtre : franchissement à coûts différents pour le survivant et le tueur, bloquée par l'Entité", () => {
  const { soup, spec } = ground();
  box(soup, [-10, -1000, 0], [10, 1000, 300]);
  const survivor = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const killer = buildGraph(soup, spec, KILLER, SLOPE);
  const window = (graph: typeof survivor, cost: number): SearchLink[] => {
    const left = node(graph, -80, 0);
    const right = node(graph, 80, 0);
    return [{ from: left, to: right, cost, kind: "window", id: "w" }, { from: right, to: left, cost, kind: "window", id: "w" }];
  };
  const survivorPath = findPath(survivor, node(survivor, -500, 0), node(survivor, 500, 0), { costs: COSTS, links: window(survivor, 0.5) })!;
  const killerPath = findPath(killer, node(killer, -500, 0), node(killer, 500, 0), { costs: { speed: 460, dropCost: null }, links: window(killer, 1.7) })!;
  assert.deepEqual(survivorPath.edges.map((edge) => edge.kind), ["window"]);
  const vaultIndex = survivorPath.points.findIndex((point) => point.edge === "window");
  const vaultLength = Math.hypot(survivorPath.points[vaultIndex]!.x - survivorPath.points[vaultIndex - 1]!.x, survivorPath.points[vaultIndex]!.y - survivorPath.points[vaultIndex - 1]!.y);
  assert.ok(Math.abs(survivorPath.time - (survivorPath.horizontal - vaultLength) / SPEED - 0.5) < 0.01, "temps = course + durée du saut");
  assert.deepEqual(killerPath.edges, [{ kind: "window", id: "w", cost: 1.7 }]);
  const killerWalk = killerPath.points.reduce((sum, point, index) => (index && point.edge === "walk" ? sum + Math.hypot(point.x - killerPath.points[index - 1]!.x, point.y - killerPath.points[index - 1]!.y) : sum), 0);
  assert.ok(Math.abs(killerPath.time - killerWalk / 460 - 1.7) < 0.01, "temps du tueur = course + 1,7 s de franchissement");
  assert.equal(findPath(survivor, node(survivor, -500, 0), node(survivor, 500, 0), { costs: COSTS }), null, "fenêtre bloquée : plus de passage");
});

test("palette tombée : le survivant saute, le tueur casse ; détruite : passage libre", () => {
  const { soup, spec } = ground();
  box(soup, [-10, -1000, 0], [10, -100, 300]);
  box(soup, [-10, 100, 0], [10, 1000, 300]);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const start = node(graph, -500, 0);
  const end = node(graph, 500, 0);
  const free = findPath(graph, start, end, { costs: COSTS })!;
  // Dropped pallet: the gap nodes are blocked; links cross it.
  const blocked = new Uint8Array(graph.nodeCount);
  for (let n = 0; n < graph.nodeCount; n += 1) {
    const x = graph.spec.originX + ((graph.column[n]! % graph.spec.width) + 0.5) * 20;
    const y = graph.spec.originY + (Math.floor(graph.column[n]! / graph.spec.width) + 0.5) * 20;
    if (Math.abs(x) < 60 && Math.abs(y) < 100) blocked[n] = 1;
  }
  const left = node(graph, -100, 0);
  const right = node(graph, 100, 0);
  const vault: SearchLink[] = [{ from: left, to: right, cost: 1.1, kind: "pallet-vault", id: "p" }, { from: right, to: left, cost: 1.1, kind: "pallet-vault", id: "p" }];
  const vaulted = findPath(graph, start, end, { costs: COSTS, blocked, links: vault })!;
  assert.deepEqual(vaulted.edges.map((edge) => edge.kind), ["pallet-vault"]);
  assert.ok(vaulted.time > free.time + 0.5);
  assert.equal(findPath(graph, start, end, { costs: COSTS, blocked }), null, "palette tombée sans saut : bloqué");
});

test("crochet désactivé et crochet à un autre étage : le champ multi-sources suit les crochets disponibles", () => {
  const { soup, spec } = ground();
  box(soup, [200, -300, 0], [800, 300, 300], true);
  for (let step = 0; step < 10; step += 1) box(soup, [200 - (step + 1) * 40, -100, 0], [200 - step * 40, 100, 300 - step * 30], true);
  const graph = buildGraph(soup, spec, KILLER, SLOPE);
  const hookGround = node(graph, -800, 800);
  const hookUpstairs = node(graph, 700, 0, 300);
  const point = node(graph, -100, 0);
  const costs = { speed: 368, dropCost: () => 0 };
  const both = search(graph, [{ node: hookGround }, { node: hookUpstairs }], { costs, direction: "reverse" });
  const onlyUpstairs = search(graph, [{ node: hookUpstairs }], { costs, direction: "reverse" });
  assert.ok(both.cost[point]! <= onlyUpstairs.cost[point]!);
  // The upstairs hook is reached by the stairs: the path climbs.
  const steps = tracePath(onlyUpstairs, point, "reverse");
  assert.equal(steps.at(-1)!.node, hookUpstairs);
  assert.ok(steps.some((step) => graph.spans.floor[step.node]! > 100 && graph.spans.floor[step.node]! < 290));
});

test("plusieurs chemins de longueurs différentes : le plus court est choisi", () => {
  const { soup, spec } = ground();
  // Two openings: near one at y = 200 (wide), far one at y = −800.
  box(soup, [-10, -700, 0], [10, 100, 300]);
  box(soup, [-10, 300, 0], [10, 1000, 300]);
  box(soup, [-10, -1000, 0], [10, -900, 300]);
  const graph = buildGraph(soup, spec, SURVIVOR, SLOPE);
  const path = findPath(graph, node(graph, -500, 150), node(graph, 500, 150), { costs: COSTS })!;
  assert.ok(path.horizontal < 1100, `${path.horizontal}`);
});

test("format binaire : aller-retour sans perte (au centimètre)", () => {
  const { soup, spec } = ground(400);
  box(soup, [0, 0, 0], [200, 200, 150], true);
  const spans = buildOpenSpans(soup, spec, SURVIVOR, SLOPE);
  const [decoded] = decodeNavLayers(encodeNavLayers([{ role: "survivor", spans }]));
  assert.equal(decoded!.role, "survivor");
  assert.deepEqual([...decoded!.spans.columnStart], [...spans.columnStart]);
  assert.deepEqual([...decoded!.spans.floor], [...spans.floor].map(Math.round));
  const graph = buildNavGraph(decoded!.spans, SURVIVOR);
  assert.ok(graph.walkable.some(Boolean));
});

test("profils : capsules et pente lues dans le registre des constantes", () => {
  assert.deepEqual(survivorAgent(), SURVIVOR);
  assert.deepEqual(killerAgent(), KILLER);
  assert.ok(Math.abs(walkableSlopeCos() - SLOPE) < 1e-9);
});

test("lignes de vue : un mur masque, un muret bas non, la végétation est comptée sans masquer", async () => {
  const { Heightfield } = await import("../src/services/map-analysis/heightfield.js");
  const { spanField, lineOfSight, encodeSpanFields, decodeSpanFields } = await import("../src/services/map-analysis/visibility.js");
  const spec: GridSpec = { originX: -1000, originY: -1000, width: 100, height: 100, cellSize: 20 };
  const opaqueSoup = new TriangleSoup();
  box(opaqueSoup, [-1000, -1000, -20], [1000, 1000, 0]);
  box(opaqueSoup, [-10, -200, 0], [10, 200, 300]);
  box(opaqueSoup, [300, -200, 0], [320, 200, 60]);
  const softSoup = new TriangleSoup();
  box(softSoup, [-600, -100, 0], [-500, 100, 150]);
  const field = (soup: TriangleSoup) => { const heights = new Heightfield(spec); heights.rasterize(soup, { walkableSlopeCos: 1, mergeThreshold: 0 }); return spanField(heights); };
  const opaque = field(opaqueSoup);
  const soft = field(softSoup);
  const eye = 160;
  assert.equal(lineOfSight(opaque, [-300, 0, eye], [200, 0, eye], soft).visible, false, "mur de 3 m");
  assert.equal(lineOfSight(opaque, [-300, 300, eye], [200, 300, eye], soft).visible, true, "à côté du mur");
  assert.equal(lineOfSight(opaque, [200, 0, eye], [500, 0, eye], soft).visible, true, "muret de 60 cm sous la ligne des yeux");
  assert.equal(lineOfSight(opaque, [200, 0, 30], [500, 0, 30], soft).visible, false, "muret à 30 cm du sol");
  const through = lineOfSight(opaque, [-800, 0, eye - 50], [-300, 0, eye - 50], soft);
  assert.equal(through.visible, true);
  // Grouped surface contacts: exact up to one cell (20 cm).
  assert.ok(Math.abs(through.foliage - 100) <= 21, `végétation traversée ${through.foliage}`);
  const decoded = decodeSpanFields(encodeSpanFields([{ name: "opaque", field: opaque }]));
  assert.equal(lineOfSight(decoded.get("opaque")!, [-300, 0, eye], [200, 0, eye]).visible, false);
});
