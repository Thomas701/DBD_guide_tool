/**
 * Generators and 3-gen prevention, and killer patrols. Travel times are the killer's real times (killer profile,
 * scenario obstacles), never straight lines.
 *
 * - A group of generators is easier to defend when the killer's patrol between them is short: for a triple, the
 *   patrol time is the fastest closed tour (both orientations, drops make times asymmetric).
 * - Priority for survivors: generators that belong to the tightest remaining triples (repairing them first prevents
 *   the killer from keeping the last generators close together).
 */
import { gameConstant } from "../../data/game-constants.js";
import { nodeX, nodeY, nodeZ } from "./nav-graph.js";
import { search, tracePath } from "./pathfinding.js";
import { effectiveState } from "./scenario.js";
import type { AnalysisSession, Point3 } from "./session.js";
import { lineOfSight } from "./visibility.js";

export interface GeneratorInfo {
  id: string;
  source: "variant" | "potential";
  position: Point3;
  level: string | null;
  state: string;
  node: number;
}

export interface TripleInfo {
  ids: [string, string, string];
  /** Fastest closed patrol (s). */
  patrol: number;
  /** Pairs with a line of sight between generators (out of 3). */
  sightPairs: number;
  levelChanges: number;
}

export interface GeneratorAnalysis {
  generators: GeneratorInfo[];
  /** times[i][j] = killer time from generator i to j (s). */
  times: number[][];
  triples: TripleInfo[];
  priorities: { id: string; tightestPatrol: number; rank: number }[];
  avoid: TripleInfo[];
  completed: string[];
  hypothetical: boolean;
  assumptions: string[];
}

export function scenarioGenerators(session: AnalysisSession): GeneratorInfo[] {
  const result: GeneratorInfo[] = [];
  for (const object of session.scene.objects) {
    if (object.category !== "generator") continue;
    const state = effectiveState(session.scenario, object);
    if (state === "absent") continue;
    result.push({ id: object.id, source: "variant", position: [object.position[0]!, object.position[1]!, object.position[2]!], level: object.level, state, node: session.meta.anchors.objects[object.id]?.killer ?? -1 });
  }
  for (const index of session.scenario.addedPotential) {
    const point = session.scene.potential[index];
    if (!point || point.category !== "generator") continue;
    result.push({ id: `potentiel-${index}`, source: "potential", position: [point.position[0]!, point.position[1]!, point.position[2]!], level: null, state: session.scenario.objects[`potentiel-${index}`] ?? "unrepaired", node: session.meta.anchors.potential[index]?.killer ?? -1 });
  }
  return result.filter((generator) => generator.node >= 0);
}

/** Killer travel times between points (one search per point). */
export function travelMatrix(session: AnalysisSession, nodes: readonly number[]): { times: number[][]; paths: (from: number, to: number) => Point3[] } {
  const killer = session.profile("killer");
  const graph = session.graphs.killer;
  const results = nodes.map((node) => search(graph, [{ node }], session.searchOptions(killer, { maxCost: 120 })));
  return {
    times: results.map((result) => nodes.map((node) => result.cost[node]!)),
    paths: (from, to) => tracePath(results[from]!, nodes[to]!).filter((_, index) => index % 2 === 0).map((step) => [nodeX(graph, step.node), nodeY(graph, step.node), nodeZ(graph, step.node)] as Point3),
  };
}

export function analyseGenerators(session: AnalysisSession): GeneratorAnalysis {
  const generators = scenarioGenerators(session);
  const remaining = generators.filter((generator) => generator.state !== "completed");
  const { times } = travelMatrix(session, generators.map((generator) => generator.node));
  const index = new Map(generators.map((generator, position) => [generator.id, position]));
  const t = (a: string, b: string) => times[index.get(a)!]![index.get(b)!]!;
  const occluders = session.occluders.opaque;
  const sees = (a: GeneratorInfo, b: GeneratorInfo) => (occluders ? lineOfSight(occluders, [a.position[0], a.position[1], a.position[2] + 120], [b.position[0], b.position[1], b.position[2] + 120]).visible : false);
  const triples: TripleInfo[] = [];
  for (let a = 0; a < remaining.length; a += 1) {
    for (let b = a + 1; b < remaining.length; b += 1) {
      for (let c = b + 1; c < remaining.length; c += 1) {
        const [x, y, z] = [remaining[a]!, remaining[b]!, remaining[c]!];
        const patrol = Math.min(t(x.id, y.id) + t(y.id, z.id) + t(z.id, x.id), t(x.id, z.id) + t(z.id, y.id) + t(y.id, x.id));
        if (!Number.isFinite(patrol)) continue;
        const levels = new Set([x.level, y.level, z.level]);
        triples.push({ ids: [x.id, y.id, z.id], patrol, sightPairs: [sees(x, y), sees(y, z), sees(z, x)].filter(Boolean).length, levelChanges: levels.size - 1 });
      }
    }
  }
  triples.sort((a, b) => a.patrol - b.patrol);
  const priorities = remaining.map((generator) => ({ id: generator.id, tightestPatrol: Math.min(...triples.filter((triple) => triple.ids.includes(generator.id)).map((triple) => triple.patrol), Infinity), rank: 0 }))
    .sort((a, b) => a.tightestPatrol - b.tightestPatrol);
  priorities.forEach((item, position) => { item.rank = position + 1; });
  const expected = gameConstant("generator.count");
  return {
    generators,
    times,
    triples,
    priorities,
    avoid: triples.slice(0, 3),
    completed: generators.filter((generator) => generator.state === "completed").map((generator) => generator.id),
    hypothetical: generators.length !== expected || generators.some((generator) => generator.source === "potential"),
    assumptions: [
      "Temps de patrouille : tournée fermée la plus rapide du tueur (profil du scénario) entre les trois générateurs, sans pouvoir.",
      "Ligne de vue entre deux générateurs : à 1,2 m de hauteur, occultants opaques du jeu.",
      `Une partie standard compte ${expected} générateurs ; une configuration manuelle différente est signalée comme hypothétique.`,
      "Priorité : générateurs appartenant aux trios les plus courts à patrouiller — les réparer d'abord empêche de finir sur un regroupement facile à défendre.",
      "Un générateur « terminé » ne fait plus partie des combinaisons ; « en cours » compte comme restant.",
    ],
  };
}

// ── Patrol calculator ────────────────────────────────────────────────────────────────────────

export type PatrolObjective = "fastest" | "coverage" | "priority" | "visibility";

export interface PatrolTarget { id: string; label: string; position: Point3; weight?: number }

export interface PatrolResult {
  order: string[];
  /** Total cycle time (s) and length (cm). */
  time: number;
  length: number;
  legs: { from: string; to: string; time: number }[];
  path: Point3[];
  farthest: { id: string; time: number } | null;
  /** Per target: time from the patrol's centre of mass (s), lower = easier to watch. */
  reach: { id: string; time: number }[];
  covered: string[];
  objective: PatrolObjective;
  assumptions: string[];
}

/** Held–Karp (exact) up to 12 targets, nearest neighbour + 2-opt beyond. */
export function bestTour(times: number[][], weights: number[] | null): number[] {
  const n = times.length;
  if (n <= 1) return [0];
  const cost = (a: number, b: number) => times[a]![b]! * (weights ? 1 / Math.max(0.2, (weights[b]! + weights[a]!) / 2) : 1);
  if (n <= 12) {
    const size = 1 << n;
    const dp = new Float64Array(size * n).fill(Infinity);
    const parent = new Int8Array(size * n).fill(-1);
    dp[1 * n + 0] = 0;
    for (let mask = 1; mask < size; mask += 2) {
      for (let last = 0; last < n; last += 1) {
        const current = dp[mask * n + last]!;
        if (!Number.isFinite(current)) continue;
        for (let next = 1; next < n; next += 1) {
          if (mask & (1 << next)) continue;
          const nextMask = mask | (1 << next);
          const value = current + cost(last, next);
          if (value < dp[nextMask * n + next]!) { dp[nextMask * n + next] = value; parent[nextMask * n + next] = last; }
        }
      }
    }
    let best = Infinity, last = -1;
    for (let end = 1; end < n; end += 1) {
      const value = dp[(size - 1) * n + end]! + cost(end, 0);
      if (value < best) { best = value; last = end; }
    }
    const order: number[] = [];
    let mask = size - 1;
    while (last !== -1) { order.push(last); const previous = parent[mask * n + last]!; mask &= ~(1 << last); last = previous; }
    return order.reverse();
  }
  const order = [0];
  const used = new Set([0]);
  while (order.length < n) {
    const last = order[order.length - 1]!;
    let best = -1;
    for (let next = 0; next < n; next += 1) if (!used.has(next) && (best === -1 || cost(last, next) < cost(last, best))) best = next;
    order.push(best); used.add(best);
  }
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 1; i < n - 1; i += 1) for (let j = i + 1; j < n; j += 1) {
      const a = order[i - 1]!, b = order[i]!, c = order[j]!, d = order[(j + 1) % n]!;
      if (cost(a, c) + cost(b, d) + 1e-9 < cost(a, b) + cost(c, d)) { order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse()); improved = true; }
    }
  }
  return order;
}

export function patrol(session: AnalysisSession, targets: PatrolTarget[], objective: PatrolObjective, budget = 60): PatrolResult {
  const nodes = targets.map((target) => session.snap(target.position, "killer", 300, session.profile("killer")));
  const valid = targets.filter((_, index) => nodes[index]! >= 0);
  const validNodes = nodes.filter((node) => node >= 0);
  const { times, paths } = travelMatrix(session, validNodes);
  let indices = valid.map((_, index) => index);
  if (objective === "coverage") {
    // Greedy orienteering: add the closest target while the closed tour fits in the time budget.
    const chosen = [0];
    let tourTime = 0;
    for (;;) {
      let bestNext = -1, bestTime = Infinity;
      for (const candidate of indices) {
        if (chosen.includes(candidate)) continue;
        const trial = bestTour(subMatrix(times, [...chosen, candidate]), null).map((position) => [...chosen, candidate][position]!);
        const time = tourCost(times, trial);
        if (time <= budget && time < bestTime) { bestTime = time; bestNext = candidate; }
      }
      if (bestNext === -1) break;
      chosen.push(bestNext);
      tourTime = bestTime;
    }
    indices = chosen;
    void tourTime;
  }
  const weights = objective === "priority" ? indices.map((index) => valid[index]!.weight ?? 1) : null;
  let visibility: number[] | null = null;
  if (objective === "visibility" && session.occluders.opaque) {
    // Targets seen from many other targets are cheaper to watch: weight = 1 + number of targets in sight.
    visibility = indices.map((a) => 1 + indices.filter((b) => b !== a && lineOfSight(session.occluders.opaque!, [...valid[a]!.position.slice(0, 2), valid[a]!.position[2] + 150] as Point3, [...valid[b]!.position.slice(0, 2), valid[b]!.position[2] + 100] as Point3).visible).length);
  }
  const order = bestTour(subMatrix(times, indices), weights ?? visibility).map((position) => indices[position]!);
  const legs = order.map((from, position) => {
    const to = order[(position + 1) % order.length]!;
    return { from: valid[from]!.id, to: valid[to]!.id, time: times[from]![to]! };
  });
  const path = order.flatMap((from, position) => paths(from, order[(position + 1) % order.length]!));
  const total = legs.reduce((sum, leg) => sum + leg.time, 0);
  const reach = indices.map((index) => ({ id: valid[index]!.id, time: Math.max(...indices.map((other) => times[other]![index]!)) }));
  const farthest = [...reach].sort((a, b) => b.time - a.time)[0] ?? null;
  return {
    order: order.map((index) => valid[index]!.id),
    time: total,
    length: total * session.profile("killer").speed,
    legs,
    path,
    farthest,
    reach,
    covered: order.map((index) => valid[index]!.id),
    objective,
    assumptions: [
      "Temps réels du tueur choisi (collisions, palettes, fenêtres et murs du scénario), sans pouvoir.",
      targets.length <= 12 ? "Circuit optimal exact (programmation dynamique de Held-Karp)." : "Circuit approché (plus proche voisin puis 2-opt) au-delà de 12 objectifs.",
      objective === "coverage" ? `Couverture : le plus d'objectifs possible dans une tournée de ${budget} s.` : objective === "priority" ? "Priorités : les trajets vers les objectifs importants coûtent moins cher dans l'optimisation." : objective === "visibility" ? "Visibilité : les objectifs visibles depuis d'autres coûtent moins cher (lignes de vue à 1,5 m)." : "Circuit le plus rapide.",
      "« Difficile à défendre » : objectif dont le trajet le plus long depuis un autre objectif est élevé.",
    ],
  };
}

function subMatrix(times: number[][], indices: number[]): number[][] {
  return indices.map((a) => indices.map((b) => times[a]![b]!));
}

function tourCost(times: number[][], order: number[]): number {
  return order.reduce((sum, from, position) => sum + times[from]![order[(position + 1) % order.length]!]!, 0);
}
