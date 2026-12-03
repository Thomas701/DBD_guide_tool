/**
 * Killer-specific analyses. Each module states how completely the power is modelled; no generic model is applied to
 * a power it does not describe. Values come from the registry (power.* constants read in the killers' tables).
 */
import { gameConstant } from "../../data/game-constants.js";
import { nodeX, nodeY, nodeZ, type NavGraph } from "./nav-graph.js";
import { canWalkStraight, search } from "./pathfinding.js";
import type { AnalysisSession, NodeValues, Point3 } from "./session.js";
import { summariseValues } from "./session.js";
import { lineOfSight } from "./visibility.js";

export type ModuleStatus = "complete" | "partial" | "unsupported";

export interface KillerModule {
  id: string;
  killer: string;
  title: string;
  status: ModuleStatus;
  needsPoint: boolean;
  description: string;
  constants: string[];
}

export const KILLER_MODULES: KillerModule[] = [
  { id: "nurse", killer: "L'Infirmière", title: "Portée des téléportations", status: "partial", needsPoint: true, description: "Zones atteignables en 1 ou 2 téléportations (portée en ligne droite, à travers murs et étages) et raccourcis par rapport à la marche.", constants: ["power.nurse.blink_max_range", "power.nurse.blink_min_range", "power.nurse.blink_charges", "power.nurse.blink_fatigue"] },
  { id: "huntress", killer: "La Chasseuse", title: "Lignes de tir des hachettes", status: "partial", needsPoint: true, description: "Surfaces visibles depuis le point (lignes de tir dégagées) et durée de vol à vitesse minimale / maximale.", constants: ["power.huntress.hatchet_min_speed", "power.huntress.hatchet_max_speed", "power.huntress.hatchet_windup"] },
  { id: "hillbilly", killer: "Le Montagnard", title: "Couloirs de sprint", status: "partial", needsPoint: false, description: "Longueur de la plus longue ligne droite praticable depuis chaque point (couloirs dégagés pour la tronçonneuse).", constants: ["power.hillbilly.chainsaw_sprint_speed"] },
  { id: "blight", killer: "Le Fléau", title: "Couloirs et surfaces de rebond", status: "partial", needsPoint: false, description: "Lignes droites praticables et murs proches (surfaces sur lesquelles une ruée peut rebondir).", constants: ["power.blight.rush_speed", "power.blight.rush_tokens"] },
  { id: "dredge", killer: "Le Dredge", title: "Réseau de casiers", status: "partial", needsPoint: false, description: "Temps de marche jusqu'au casier le plus proche (couverture du réseau), zones éloignées de tout casier.", constants: [] },
  { id: "trapper", killer: "Le Piégeur", title: "Passages étroits et obligatoires", status: "partial", needsPoint: false, description: "Passages étroits empruntés par de nombreux chemins entre générateurs, crochets et structures (emplacements de pièges potentiels).", constants: ["navigation.survivor_radius"] },
  { id: "hag", killer: "La Sorcière", title: "Passages de contrôle", status: "partial", needsPoint: false, description: "Mêmes passages obligatoires que le Piégeur ; la portée de déclenchement des pièges n'est pas dans le registre.", constants: [] },
];

export interface ModuleResult {
  module: KillerModule;
  values: NodeValues | null;
  summary: { label: string; value: string }[];
  legend: { value: number; label: string; color: [number, number, number] }[];
  lines: Point3[][];
  assumptions: string[];
}

const UNSUPPORTED_NOTE = "Les autres pouvoirs ne sont pas pris en charge : aucun modèle générique n'est appliqué.";

export function runKillerModule(session: AnalysisSession, id: string, point: Point3 | null): ModuleResult {
  const module = KILLER_MODULES.find((item) => item.id === id);
  if (!module) throw new Error(`Module inconnu : ${id}`);
  switch (id) {
    case "nurse": return nurse(session, module, point);
    case "huntress": return huntress(session, module, point);
    case "hillbilly": case "blight": return corridors(session, module);
    case "dredge": return lockers(session, module);
    default: return chokepoints(session, module);
  }
}

function requirePoint(point: Point3 | null): Point3 {
  if (!point) throw new Error("Choisissez un point sur la map.");
  return point;
}

function nurse(session: AnalysisSession, module: KillerModule, point: Point3 | null): ModuleResult {
  const graph = session.graphs.killer;
  const origin = requirePoint(point);
  const start = session.snap(origin, "killer", 250);
  const maxRange = gameConstant("power.nurse.blink_max_range") * 100;
  const charges = gameConstant("power.nurse.blink_charges");
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  const walk = start >= 0 ? search(graph, [{ node: start }], session.searchOptions(session.profile("killer"), { maxCost: 30 })) : null;
  let shortcuts = 0;
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node]) continue;
    const distance = Math.hypot(nodeX(graph, node) - origin[0], nodeY(graph, node) - origin[1], nodeZ(graph, node) - origin[2]);
    const blinks = Math.ceil(distance / maxRange);
    if (blinks > charges) continue;
    values[node] = blinks;
    const walking = walk?.cost[node] ?? Infinity;
    if (blinks >= 1 && walking * session.profile("killer").speed > distance * 2) shortcuts += 1;
  }
  return {
    module, values: summariseValues("killer", graph, values),
    summary: [
      { label: "Portée d'une téléportation", value: `${(maxRange / 100).toFixed(0)} m` },
      { label: "Charges", value: String(charges) },
      { label: "Surfaces où la téléportation est 2× plus courte que la marche", value: `${Math.round(shortcuts * (graph.spec.cellSize / 100) ** 2)} m²` },
    ],
    legend: [{ value: 1, label: "1 téléportation", color: [120, 200, 255] }, { value: 2, label: "2 téléportations", color: [180, 110, 255] }],
    lines: [],
    assumptions: [
      `Distance en ligne droite (3D) jusqu'à ${(maxRange / 100).toFixed(0)} m par téléportation, à travers murs et étages (le pouvoir ignore les obstacles).`,
      `Fatigue de ${gameConstant("power.nurse.blink_fatigue")} s et recharge de ${gameConstant("power.nurse.blink_recharge")} s non intégrées au calcul de zone.`,
      "Les volumes « BlinkBlocker » (profil de collision du jeu réservé à l'Infirmière) ne sont pas encore exclus : modélisation partielle.",
      UNSUPPORTED_NOTE,
    ],
  };
}

function huntress(session: AnalysisSession, module: KillerModule, point: Point3 | null): ModuleResult {
  const clicked = requirePoint(point);
  const standing = session.snap(clicked, "survivor", 250);
  const origin = standing >= 0 ? session.nodePoint("survivor", standing) : clicked;
  const occluders = session.occluders.opaque;
  if (!occluders) throw new Error("Occultants en cours de chargement.");
  const graph = session.graphs.survivor;
  const minSpeed = gameConstant("power.huntress.hatchet_min_speed") * 100;
  const maxSpeed = gameConstant("power.huntress.hatchet_max_speed") * 100;
  const radius = 4000;
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  const eye: Point3 = [origin[0], origin[1], origin[2] + 160];
  let open = 0, total = 0;
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node]) continue;
    const x = nodeX(graph, node), y = nodeY(graph, node), z = nodeZ(graph, node);
    const distance = Math.hypot(x - origin[0], y - origin[1]);
    if (distance > radius) continue;
    total += 1;
    if (!lineOfSight(occluders, eye, [x, y, z + 100]).visible) continue;
    open += 1;
    values[node] = distance / minSpeed;
  }
  return {
    module, values: summariseValues("survivor", graph, values),
    summary: [
      { label: "Surfaces en ligne de tir (40 m)", value: `${Math.round(open * (graph.spec.cellSize / 100) ** 2)} m² (${total ? Math.round((open / total) * 100) : 0} %)` },
      { label: "Vol sur 20 m", value: `${(2000 / maxSpeed).toFixed(2)} – ${(2000 / minSpeed).toFixed(2)} s` },
      { label: "Préparation du lancer", value: `${gameConstant("power.huntress.hatchet_windup")} s` },
    ],
    legend: [{ value: 0, label: "0 s", color: [255, 230, 120] }, { value: 1, label: "1 s de vol", color: [255, 120, 60] }, { value: 1.6, label: "1,6 s", color: [180, 40, 40] }],
    lines: [],
    assumptions: [
      "Ligne de tir = trajectoire droite dégagée des occultants opaques, des yeux (1,6 m) au torse (1 m) ; la chute de la hachette (gravité) n'est pas modélisée.",
      "Couleur = durée de vol à la vitesse minimale (lancer non chargé) ; la vitesse maximale divise ce temps par 1,6.",
      "La végétation ne bloque pas une hachette dans ce modèle (elle n'arrête pas un tracé de visibilité).",
      UNSUPPORTED_NOTE,
    ],
  };
}

/** Longest straight walkable run from each node (8 directions), in cm (sampled every 2 cells). */
function straightRuns(graph: NavGraph, blocked: Uint8Array, maxLength: number): Float32Array {
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  const directions = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
  const steps = Math.floor(maxLength / graph.spec.cellSize);
  // One node in three (performance); neighbours have nearly the same runs.
  for (let node = 0; node < graph.nodeCount; node += 3) {
    if (!graph.walkable[node] || blocked[node]) continue;
    const column = graph.column[node]!;
    const cx = column % graph.spec.width, cy = Math.floor(column / graph.spec.width);
    let best = 0;
    for (const [dx, dy] of directions) {
      // Binary search of the farthest straight-walkable target along the direction.
      let low = 0, high = steps;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const x = cx + dx * mid, y = cy + dy * mid;
        if (x < 0 || y < 0 || x >= graph.spec.width || y >= graph.spec.height) { high = mid - 1; continue; }
        const target = (() => {
          const c = y * graph.spec.width + x;
          let found = -1;
          for (let other = graph.spans.columnStart[c]!; other < graph.spans.columnStart[c + 1]!; other += 1) if (Math.abs(graph.spans.floor[other]! - graph.spans.floor[node]!) < 120) found = other;
          return found;
        })();
        if (target !== -1 && canWalkStraight(graph, node, target, blocked)) low = mid; else high = mid - 1;
      }
      best = Math.max(best, low * graph.spec.cellSize * Math.hypot(dx, dy));
    }
    values[node] = best;
  }
  return values;
}

function corridors(session: AnalysisSession, module: KillerModule): ModuleResult {
  const killer = session.profile("killer");
  const graph = session.graphs.killer;
  const values = straightRuns(graph, session.appliedFor(killer).blocked, 3000);
  let long = 0, total = 0;
  for (const value of values) { if (Number.isNaN(value)) continue; total += 1; if (value >= 1500) long += 1; }
  const speed = module.id === "hillbilly" ? gameConstant("power.hillbilly.chainsaw_sprint_speed") : gameConstant("power.blight.rush_speed");
  return {
    module, values: summariseValues("killer", graph, values),
    summary: [
      { label: "Points avec une ligne droite ≥ 15 m", value: `${total ? Math.round((long / total) * 100) : 0} %` },
      { label: module.id === "hillbilly" ? "Sprint de tronçonneuse" : "Vitesse de ruée", value: `${speed.toLocaleString("fr-FR")} m/s (${(15 / speed).toFixed(1)} s pour 15 m)` },
    ],
    legend: [{ value: 0, label: "0 m", color: [60, 60, 90] }, { value: 800, label: "8 m", color: [90, 140, 230] }, { value: 1500, label: "15 m", color: [255, 200, 60] }, { value: 3000, label: "≥ 30 m", color: [255, 80, 40] }],
    lines: [],
    assumptions: [
      "Plus longue ligne droite praticable par la capsule du tueur dans 8 directions (collisions du jeu, obstacles du scénario), dénivelé limité à 1,2 m.",
      module.id === "blight" ? "Les rebonds (angles, surfaces valides) ne sont pas simulés : seules les lignes droites sont mesurées." : "Virages, surchauffe et obstacles traversés par le sprint non simulés.",
      "Calcul un point sur trois (performances).",
      UNSUPPORTED_NOTE,
    ],
  };
}

function lockers(session: AnalysisSession, module: KillerModule): ModuleResult {
  const killer = session.profile("killer");
  const graph = session.graphs.killer;
  const sources = session.scene.objects.filter((object) => object.category === "locker").map((object) => session.meta.anchors.objects[object.id]?.killer ?? -1).filter((node) => node >= 0).map((node) => ({ node }));
  const result = search(graph, sources, session.searchOptions(killer, { direction: "reverse", maxCost: 40 }));
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  let far = 0, total = 0;
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node] || !Number.isFinite(result.cost[node]!)) continue;
    values[node] = result.cost[node]!;
    total += 1;
    if (result.cost[node]! > 8) far += 1;
  }
  return {
    module, values: summariseValues("killer", graph, values),
    summary: [
      { label: "Casiers", value: String(sources.length) },
      { label: "Surface à plus de 8 s de marche d'un casier", value: `${total ? Math.round((far / total) * 100) : 0} %` },
    ],
    legend: [{ value: 0, label: "0 s", color: [60, 200, 255] }, { value: 4, label: "4 s", color: [120, 120, 255] }, { value: 8, label: "8 s", color: [255, 160, 60] }, { value: 15, label: "≥ 15 s", color: [255, 60, 60] }],
    lines: [],
    assumptions: [
      "Temps de marche du tueur jusqu'au casier le plus proche (couverture du réseau de téléportation).",
      "Durée de téléportation et règles du pouvoir non intégrées (absentes du registre) : modélisation partielle.",
      UNSUPPORTED_NOTE,
    ],
  };
}

function chokepoints(session: AnalysisSession, module: KillerModule): ModuleResult {
  const survivor = session.profile("survivor");
  const graph = session.graphs.survivor;
  const blocked = session.appliedFor(survivor).blocked;
  // Objectives of the paths: generators, exit gates and basement (hooks add many redundant paths).
  const targets = session.scene.objects.filter((object) => ["generator", "exitGate", "basement"].includes(object.category)).map((object) => session.meta.anchors.objects[object.id]?.survivor ?? -1).filter((node) => node >= 0);
  const usage = new Float32Array(graph.nodeCount);
  // Paths between every pair of targets: nodes used by many of them, narrow enough to be controlled.
  for (let a = 0; a < targets.length; a += 1) {
    const result = search(graph, [{ node: targets[a]! }], session.searchOptions(survivor, { maxCost: 45 }));
    for (let b = a + 1; b < targets.length; b += 1) {
      for (let node = targets[b]!; node !== -1; node = result.parent[node]!) usage[node] = usage[node]! + 1;
    }
  }
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  const width = survivor.agent.radius * 2;
  const spots: { node: number; usage: number }[] = [];
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node] || blocked[node] || usage[node] === 0) continue;
    const corridor = graph.clearance[node]! * 2;
    if (corridor > width + 160) continue;
    values[node] = usage[node]!;
    spots.push({ node, usage: usage[node]! });
  }
  spots.sort((a, b) => b.usage - a.usage);
  const max = spots[0]?.usage ?? 1;
  return {
    module, values: summariseValues("survivor", graph, values),
    summary: [
      { label: "Objectifs reliés", value: `${targets.length} (générateurs, portes, cave)` },
      { label: "Passages étroits utilisés", value: `${spots.length} points` },
      { label: "Passage le plus emprunté", value: spots[0] ? `${spots[0].usage} chemins` : "—" },
    ],
    legend: [{ value: 1, label: "1 chemin", color: [90, 120, 200] }, { value: max / 2, label: `${Math.round(max / 2)}`, color: [255, 200, 60] }, { value: max, label: `${max} chemins`, color: [255, 60, 60] }],
    lines: [],
    assumptions: [
      `Passage étroit : couloir de moins de ${((width + 160) / 100).toFixed(1)} m (capsule du survivant + 1,6 m), mesuré par la distance aux murs.`,
      "Intensité = nombre de chemins les plus rapides entre objectifs (générateurs, portes, cave) qui y passent.",
      "Portée et règles des pièges non intégrées (absentes du registre) : emplacements indicatifs.",
      UNSUPPORTED_NOTE,
    ],
  };
}
