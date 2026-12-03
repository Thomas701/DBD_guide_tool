/**
 * Loop detection and evaluation, computed with the shared navigation engine (geometry first; names are only hints
 * for the structure type).
 *
 * For every interaction point (window, pallet) of the scenario:
 * - crossing: the two link endpoints A and B (one capsule radius beyond each face);
 * - circuit: the survivor's fastest way back from B to A WITHOUT crossing (the pallet gap is cut, no other interaction
 *   is used) = the lap run around the structure. No circuit within RING_LIMIT → isolated interaction;
 * - killer: time from A to B around (its shortcut) and through (vault / break), on its own layer and capsule.
 *
 * The chase is then simulated lap by lap, in seconds of lead (time the killer needs to reach the survivor's spot):
 *   each crossing adds  min(killer around, killer through) − survivor crossing,
 *   each lap removes    survivor lap time − killer lap time (Bloodlust tiers applied over time),
 * with the game's state changes: a window is blocked by the Entity after `window.vault_limit` vaults within
 * `window.vault_reset` s (for `window.block_time` s); a dropped pallet is broken when breaking is the killer's
 * fastest option (Bloodlust resets), and gives nothing afterwards. The first hit happens when the lead falls under the
 * lunge range. The loop is « tenable » when the lead never shrinks within 120 s.
 */
import { gameConstant } from "../../data/game-constants.js";
import { nodeX, nodeY, nodeZ } from "./nav-graph.js";
import { search, tracePath, type SearchOptions } from "./pathfinding.js";
import type { MovementProfile, NavLayerId } from "./profiles.js";
import { effectiveState, type NavMeta, type ObjectState } from "./scenario.js";
import type { AnalysisSession, Point3 } from "./session.js";
import { lineOfSight } from "./visibility.js";

export type InteractionKind = "window" | "pallet";
export type LoopClass = "very-good" | "good" | "situational" | "dangerous";

export const LOOP_CLASS_LABELS: Record<LoopClass, string> = { "very-good": "Très favorable", good: "Favorable", situational: "Situationnel", dangerous: "Dangereux" };

/** Classification thresholds (seconds before the first hit at the low lead). Shown to the user. */
export const LOOP_THRESHOLDS = { veryGood: 40, good: 20, situational: 10 };
/** Initial leads (m) used for the time intervals. */
export const DEFAULT_LEADS = { low: 8, high: 14 };
/** Longest circuit still considered a loop (survivor seconds ≈ 60 m). */
export const RING_LIMIT = 15;
const HORIZON = 120;

export interface InteractionPoint {
  objectId: string;
  kind: InteractionKind;
  centre: Point3;
  survivor: { from: number; to: number } | null;
  killer: { from: number; to: number } | null;
  /** Nodes blocked by the pallet when dropped (cut that forces the circuit around). */
  cut: Record<NavLayerId, number[]>;
  state: ObjectState;
  hint: string | null;
}

export type EvaluatedState = "open" | "available" | "dropped" | "destroyed";

export interface StateEvaluation {
  objectId: string;
  kind: InteractionKind;
  state: EvaluatedState;
  usable: boolean;
  survivorCross: number | null;
  killerThrough: number | null;
  killerAround: number | null;
  /** Lead gained by one crossing (s). */
  gain: number | null;
  ringSurvivor: number | null;
  ringKiller: number | null;
  /** Circuit length including the crossing (cm). */
  ringLength: number | null;
  /** Lead lost per lap at base speeds (s). */
  lapLoss: number | null;
  /** Seconds before the first hit for the low / high initial leads (Infinity = tenable over the horizon). */
  firstHit: [number, number] | null;
  /** Seconds before being downed when healthy (two hits), same leads. */
  down: [number, number] | null;
  tenable: boolean;
  loopClass: LoopClass;
  reasons: string[];
}

export interface LoopStructure {
  id: string;
  kind: string;
  label: string;
  interactions: string[];
  windows: number;
  pallets: number;
  centre: Point3;
  level: string | null;
  ring: Point3[];
  killerShortcut: Point3[];
  evaluations: StateEvaluation[];
  classWithPallets: LoopClass;
  classWithoutPallets: LoopClass;
  /** Favourable only thanks to a pallet: unusable once it is broken. */
  palletDependent: boolean;
  openings: number;
  nearestStructure: { id: string; time: number } | null;
  hiddenShare: number | null;
  criteria: string[];
}

export interface LoopAnalysis {
  structures: LoopStructure[];
  isolated: string[];
  thresholds: typeof LOOP_THRESHOLDS;
  leads: typeof DEFAULT_LEADS;
  assumptions: string[];
}

/** Interaction points of the variant with their state in the scenario. */
export function interactionPoints(session: AnalysisSession, sceneObjects: { id: string; category: string }[], hints: Map<string, string> = new Map()): InteractionPoint[] {
  const meta: NavMeta = session.meta;
  const byObject = new Map<string, InteractionPoint>();
  for (const link of meta.links) {
    if (link.category !== "vault" && link.category !== "pallet") continue;
    const object = sceneObjects.find((item) => item.id === link.objectId);
    let point = byObject.get(link.objectId);
    if (!point) {
      const dynamic = meta.dynamicObjects.find((item) => item.objectId === link.objectId || item.id === link.objectId);
      point = {
        objectId: link.objectId,
        kind: link.category === "vault" ? "window" : "pallet",
        centre: [link.centre[0]!, link.centre[1]!, link.centre[2]!],
        survivor: null,
        killer: null,
        cut: { survivor: dynamic?.states.down?.survivor ?? [], killer: dynamic?.states.down?.killer ?? [] },
        state: effectiveState(session.scenario, { id: link.objectId, category: object?.category ?? link.category }),
        hint: hints.get(link.objectId) ?? null,
      };
      byObject.set(link.objectId, point);
    }
    point[link.layer] = { from: link.from, to: link.to };
  }
  return [...byObject.values()];
}

interface PathResult { time: number; length: number; nodes: number[] }

/** Fastest path without links, with extra blocked nodes; null beyond `limit` s. */
function fastest(session: AnalysisSession, profile: MovementProfile, from: number, to: number, extraBlocked: readonly number[], limit: number): PathResult | null {
  const graph = session.graphs[profile.layer];
  const blocked = session.appliedFor(profile).blocked.slice();
  for (const node of extraBlocked) blocked[node] = 1;
  blocked[from] = 0;
  blocked[to] = 0;
  const options: SearchOptions = { costs: { speed: profile.speed, dropCost: profile.costs.dropCost }, blocked, maxCost: limit, target: to };
  const result = search(graph, [{ node: from }], options);
  if (!Number.isFinite(result.cost[to]!)) return null;
  const nodes = tracePath(result, to).map((step) => step.node);
  let length = 0;
  for (let index = 1; index < nodes.length; index += 1) length += Math.hypot(nodeX(graph, nodes[index]!) - nodeX(graph, nodes[index - 1]!), nodeY(graph, nodes[index]!) - nodeY(graph, nodes[index - 1]!));
  return { time: result.cost[to]!, length, nodes };
}

function crossDistance(session: AnalysisSession, layer: NavLayerId, ends: { from: number; to: number }): number {
  const graph = session.graphs[layer];
  return Math.hypot(nodeX(graph, ends.to) - nodeX(graph, ends.from), nodeY(graph, ends.to) - nodeY(graph, ends.from));
}

/** Killer speed bonus (cm/s) after `elapsed` s of chase (registry tiers). */
export function bloodlustBonus(elapsed: number): number {
  if (elapsed >= gameConstant("killer.bloodlust.tier3")) return gameConstant("killer.bloodlust.bonus_3") * 100;
  if (elapsed >= gameConstant("killer.bloodlust.tier2")) return gameConstant("killer.bloodlust.bonus_2") * 100;
  if (elapsed >= gameConstant("killer.bloodlust.tier1")) return gameConstant("killer.bloodlust.bonus_1") * 100;
  return 0;
}

export interface LapModel {
  kind: InteractionKind;
  /** Initial state: window "open", pallet "available" | "dropped" | "destroyed". */
  state: EvaluatedState;
  survivorLap: number;
  killerLap: number;
  killerAround: number;
  /** Killer vault (window) or break + step (pallet); null when impossible. */
  killerThrough: number | null;
  /** Survivor crossing: vault (window, dropped pallet) or running through the gap (pallet up). */
  survivorVault: number;
  survivorRun: number;
  /** Killer running through the open gap (pallet destroyed). */
  killerRun: number;
}

/** Killer behaviour at pallets: fastest option each time, or breaking every dropped pallet it reaches. */
export type KillerPolicy = "fastest" | "break";

export interface LapOutcome {
  /** Seconds before the lead falls under `hitLead`, Infinity when it never does within the horizon. */
  time: number;
  crossings: number;
  events: string[];
}

/**
 * Lap-by-lap chase around one interaction. The survivor crosses first (with the initial lead), then runs the circuit.
 */
export function simulateLaps(model: LapModel, lead: number, hitLead: number, killerSpeed: number, policy: KillerPolicy = "fastest"): LapOutcome {
  const vaultLimit = gameConstant("window.vault_limit");
  const vaultReset = gameConstant("window.vault_reset");
  const blockTime = gameConstant("window.block_time");
  let state = model.state;
  let current = lead;
  let elapsed = 0;
  let chaseClock = 0;
  let crossings = 0;
  let blockedUntil = -1;
  const vaults: number[] = [];
  const events: string[] = [];
  for (let guard = 0; guard < 300 && elapsed < HORIZON; guard += 1) {
    const factor = killerSpeed / (killerSpeed + bloodlustBonus(chaseClock));
    // Crossing (a destroyed pallet leaves an open gap that both run through).
    let survivorCross = model.survivorRun;
    let killerCross = model.killerRun * factor;
    if (model.kind === "window") {
      while (vaults.length && vaults[0]! < elapsed - vaultReset) vaults.shift();
      if (elapsed >= blockedUntil) {
        survivorCross = model.survivorVault;
        killerCross = Math.min(model.killerAround * factor, model.killerThrough ?? Infinity);
        vaults.push(elapsed);
        crossings += 1;
        if (vaults.length >= vaultLimit) { blockedUntil = elapsed + blockTime; vaults.length = 0; events.push(`Fenêtre bloquée par l'Entité à ${Math.round(elapsed)} s (${vaultLimit} sauts en ${vaultReset} s).`); }
      } else {
        survivorCross = Infinity;
      }
    } else if (state === "available" || state === "dropped") {
      const breakTime = model.killerThrough ?? Infinity;
      survivorCross = state === "available" ? model.survivorRun : model.survivorVault;
      const around = model.killerAround * factor;
      killerCross = Math.min(around, breakTime);
      crossings += 1;
      if (breakTime <= around || (policy === "break" && Number.isFinite(breakTime))) {
        // Breaking: the killer spends the break time (even when going around would have been faster this lap).
        killerCross = breakTime;
        events.push(`Palette ${state === "available" ? "tombée puis " : ""}cassée par le tueur à ${Math.round(elapsed)} s.`);
        state = "destroyed";
        chaseClock = 0;
      } else if (state === "available") {
        events.push(`Palette tombée à ${Math.round(elapsed)} s ; le tueur contourne.`);
        state = "dropped";
      }
    }
    if (!Number.isFinite(survivorCross)) {
      // No usable crossing (blocked window, no pallet): the killer closes the gap on the open circuit.
      const closing = 1 - (model.killerLap * factor) / model.survivorLap;
      if (closing <= 0) return { time: Infinity, crossings, events };
      return { time: elapsed + Math.max(0, (current - hitLead) / closing), crossings, events };
    }
    current += killerCross - survivorCross;
    elapsed += survivorCross;
    chaseClock += survivorCross;
    // Lap around the structure.
    const loss = model.survivorLap - model.killerLap * factor;
    if (current - loss <= hitLead) return { time: elapsed + Math.max(0, (current - hitLead) / Math.max(1e-6, loss)) * model.survivorLap, crossings, events };
    current -= loss;
    elapsed += model.survivorLap;
    chaseClock += model.survivorLap;
  }
  return { time: Infinity, crossings, events };
}

/** Straight-line chase in the open (no interaction): seconds before the killer closes `lead` down to `hitLead`. */
export function openChaseTime(lead: number, hitLead: number, survivorSpeed: number, killerSpeed: number): number {
  const closing = killerSpeed - survivorSpeed;
  return closing <= 0 ? Infinity : Math.max(0, (lead - hitLead) * killerSpeed / closing);
}

export function hitLeadSeconds(killerSpeed: number): number {
  return gameConstant("killer.attack.lunge_range") * 100 / killerSpeed;
}

/** Lead (s) after a first hit on a healthy survivor: the killer's success cooldown and the on-hit sprint. */
export function leadAfterHit(survivorSpeed: number, killerSpeed: number): number {
  const cooldown = gameConstant("killer.attack.success_cooldown");
  const sprint = gameConstant("survivor.post_hit_sprint_duration") * (gameConstant("survivor.post_hit_sprint_speed") * 100 - survivorSpeed) / killerSpeed;
  return hitLeadSeconds(killerSpeed) + cooldown * (1 - survivorSpeed / killerSpeed) + sprint;
}

function classify(firstHitLow: number, usable: boolean): LoopClass {
  if (!usable) return "dangerous";
  if (firstHitLow >= LOOP_THRESHOLDS.veryGood) return "very-good";
  if (firstHitLow >= LOOP_THRESHOLDS.good) return "good";
  if (firstHitLow >= LOOP_THRESHOLDS.situational) return "situational";
  return "dangerous";
}

interface Geometry {
  survivorRing: PathResult | null;
  killerRing: PathResult | null;
  killerAround: PathResult | null;
  sCross: number;
  kCross: number;
}

function geometry(session: AnalysisSession, point: InteractionPoint, survivor: MovementProfile, killer: MovementProfile): Geometry | null {
  if (!point.survivor || !point.killer) return null;
  const cutSurvivor = point.kind === "pallet" ? point.cut.survivor : [];
  const cutKiller = point.kind === "pallet" ? point.cut.killer : [];
  return {
    survivorRing: fastest(session, survivor, point.survivor.to, point.survivor.from, cutSurvivor, RING_LIMIT),
    killerRing: fastest(session, killer, point.killer.to, point.killer.from, cutKiller, RING_LIMIT * 1.3),
    killerAround: fastest(session, killer, point.killer.from, point.killer.to, cutKiller, RING_LIMIT * 1.3),
    sCross: crossDistance(session, "survivor", point.survivor),
    kCross: crossDistance(session, "killer", point.killer),
  };
}

function evaluateState(point: InteractionPoint, shape: Geometry | null, state: EvaluatedState, survivor: MovementProfile, killer: MovementProfile, leads: typeof DEFAULT_LEADS): StateEvaluation {
  const base = { objectId: point.objectId, kind: point.kind, state };
  const unusable = (why: string, extra: Partial<StateEvaluation> = {}): StateEvaluation => ({
    ...base, usable: false, survivorCross: null, killerThrough: null, killerAround: null, gain: null, ringSurvivor: null, ringKiller: null, ringLength: null, lapLoss: null,
    firstHit: null, down: null, tenable: false, loopClass: "dangerous", reasons: [why], ...extra,
  });
  if (!shape) return unusable("Passage non relié au sol praticable pour l'un des rôles.");
  if (state === "destroyed") return unusable("Palette détruite ou absente : plus d'interaction à cet endroit.");
  if (point.kind === "window" && point.state === "blocked") return unusable("Fenêtre bloquée par l'Entité dans le scénario.");
  const survivorVault = point.kind === "window" ? survivor.interactions.windowVault ?? Infinity : survivor.interactions.palletVault ?? Infinity;
  const survivorRun = shape.sCross / survivor.speed;
  const killerThrough = point.kind === "window"
    ? killer.interactions.windowVault
    : killer.interactions.palletBreak !== null ? killer.interactions.palletBreak + shape.kCross / killer.speed : null;
  const around = shape.killerAround?.time ?? Infinity;
  const reasons: string[] = [];
  if (Number.isFinite(around) && killerThrough !== null) {
    reasons.push(around < killerThrough
      ? `Raccourci du tueur : contourner (${around.toFixed(1)} s) est plus rapide que ${point.kind === "window" ? "franchir" : "casser"} (${killerThrough.toFixed(1)} s).`
      : `Le tueur ${point.kind === "window" ? "franchit" : "casse"} (${killerThrough.toFixed(1)} s) plus vite qu'il ne contourne (${Number.isFinite(around) ? `${around.toFixed(1)} s` : "impossible"}).`);
  }
  if (!shape.survivorRing || !shape.killerRing) {
    return unusable(`Aucun circuit de retour de moins de ${RING_LIMIT} s : interaction isolée (gain ponctuel seulement).`, {
      usable: true, survivorCross: state === "available" ? survivorRun : survivorVault, killerThrough, killerAround: Number.isFinite(around) ? around : null,
      gain: Math.min(around, killerThrough ?? Infinity) - (state === "available" ? survivorRun : survivorVault),
    });
  }
  const gain = Math.min(around, killerThrough ?? Infinity) - (point.kind === "window" || state === "dropped" ? survivorVault : survivorRun);
  const model: LapModel = { kind: point.kind, state, survivorLap: shape.survivorRing.time, killerLap: shape.killerRing.time, killerAround: around, killerThrough, survivorVault, survivorRun, killerRun: shape.kCross / killer.speed };
  const hitLead = hitLeadSeconds(killer.speed);
  const lead = (metres: number) => metres * 100 / killer.speed;
  // The killer adopts the behaviour that ends the chase sooner (break pallets or take the fastest option).
  const worst = (initial: number) => {
    const fastest = simulateLaps(model, initial, hitLead, killer.speed, "fastest");
    if (point.kind === "window") return fastest;
    const breaking = simulateLaps(model, initial, hitLead, killer.speed, "break");
    return breaking.time < fastest.time ? breaking : fastest;
  };
  const low = worst(lead(leads.low));
  const high = worst(lead(leads.high));
  // Second chase after the first hit continues on the same structure, in the state the first chase left it.
  const afterState: EvaluatedState = low.events.some((event) => event.includes("cassée")) ? "destroyed" : low.events.some((event) => event.includes("tombée")) ? "dropped" : state;
  const second = afterState === "destroyed"
    ? { time: Math.max(0, (leadAfterHit(survivor.speed, killer.speed) - hitLead) * killer.speed / Math.max(1, killer.speed - survivor.speed)) }
    : simulateLaps({ ...model, state: afterState }, leadAfterHit(survivor.speed, killer.speed), hitLead, killer.speed);
  const cooldown = gameConstant("killer.attack.success_cooldown");
  const down: [number, number] = [low.time + cooldown + second.time, high.time + cooldown + second.time];
  const tenable = !Number.isFinite(low.time);
  reasons.push(...low.events.slice(0, 3));
  reasons.push(tenable
    ? `Tenable sur ${HORIZON} s : l'écart ne se réduit pas en suivant le circuit.`
    : `Premier coup après ${Math.round(low.time)} à ${Number.isFinite(high.time) ? Math.round(high.time) : `plus de ${HORIZON}`} s (avance de ${leads.low} à ${leads.high} m), ${low.crossings} passage(s).`);
  return {
    ...base, usable: true, survivorCross: point.kind === "window" || state === "dropped" ? survivorVault : survivorRun, killerThrough, killerAround: Number.isFinite(around) ? around : null, gain,
    ringSurvivor: shape.survivorRing.time, ringKiller: shape.killerRing.time, ringLength: shape.survivorRing.length + shape.sCross, lapLoss: shape.survivorRing.time - shape.killerRing.time,
    firstHit: [low.time, high.time], down, tenable, loopClass: classify(low.time, true), reasons,
  };
}

function openings(session: AnalysisSession, centre: Point3, radius: number): number {
  const graph = session.graphs.survivor;
  const samples = 72;
  let count = 0;
  let previous: boolean | null = null;
  let first: boolean | null = null;
  for (let step = 0; step < samples; step += 1) {
    const angle = (step / samples) * Math.PI * 2;
    const node = session.snap([centre[0] + Math.cos(angle) * radius, centre[1] + Math.sin(angle) * radius, centre[2]], "survivor", 30);
    const open = node !== -1 && Math.abs(nodeZ(graph, node) - centre[2]) < 150;
    if (first === null) first = open;
    if (open && previous === false) count += 1;
    previous = open;
  }
  if (first && previous === false) count += 1;
  return count === 0 && first ? 1 : count;
}

export const TYPE_RULES: { kind: string; label: string; rule: string }[] = [
  { kind: "shack", label: "Cabane du tueur", rule: "Emplacement ou tuile dont le nom contient « Shack »." },
  { kind: "main", label: "Structure principale", rule: "Trois passages ou plus partageant le même circuit." },
  { kind: "jungle-gym", label: "Jungle gym", rule: "Au moins une fenêtre et une palette partageant le même circuit." },
  { kind: "tl-walls", label: "Murs en T / L", rule: "Palette(s) sans fenêtre, avec un circuit de retour." },
  { kind: "long-wall", label: "Long mur", rule: "Fenêtre seule, circuit de plus de 30 m." },
  { kind: "short-wall", label: "Mur court", rule: "Fenêtre seule, circuit de 30 m au plus." },
  { kind: "isolated-pallet", label: "Palette isolée", rule: `Palette sans circuit de retour de moins de ${RING_LIMIT} s.` },
  { kind: "isolated-window", label: "Fenêtre isolée", rule: `Fenêtre sans circuit de retour de moins de ${RING_LIMIT} s.` },
];

function structureType(windows: number, pallets: number, ringLength: number | null, hints: readonly (string | null)[]): (typeof TYPE_RULES)[number] {
  const byKind = (kind: string) => TYPE_RULES.find((rule) => rule.kind === kind)!;
  if (hints.some((hint) => hint && /Shack/i.test(hint))) return byKind("shack");
  if (windows + pallets >= 3) return byKind("main");
  if (windows >= 1 && pallets >= 1) return byKind("jungle-gym");
  if (ringLength === null) return byKind(pallets ? "isolated-pallet" : "isolated-window");
  if (pallets >= 1) return byKind("tl-walls");
  return byKind(ringLength > 3000 ? "long-wall" : "short-wall");
}

function rank(evaluation: StateEvaluation | undefined): number {
  if (!evaluation?.usable || !evaluation.firstHit) return -1;
  return Number.isFinite(evaluation.firstHit[0]) ? evaluation.firstHit[0] : 1e6;
}

/** Detects structures (interactions sharing their circuit) and evaluates them in every pallet state. */
export function analyseLoops(session: AnalysisSession, sceneObjects: { id: string; category: string; level: string | null }[], hints: Map<string, string>, leads = DEFAULT_LEADS): LoopAnalysis {
  const survivor = session.profile("survivor");
  const killer = session.profile("killer");
  const points = interactionPoints(session, sceneObjects, hints);
  const evaluated = points.map((point) => {
    const shape = geometry(session, point, survivor, killer);
    const states: EvaluatedState[] = point.kind === "window" ? ["open"] : ["available", "dropped", "destroyed"];
    return { point, shape, evaluations: states.map((state) => evaluateState(point, shape, state, survivor, killer, leads)) };
  });

  // Interactions sharing a large part of their circuit, or crossings within 6 m, form one structure.
  const parent = evaluated.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index]!)));
  const ringSets = evaluated.map((item) => new Set(item.shape?.survivorRing?.nodes ?? []));
  for (let a = 0; a < evaluated.length; a += 1) {
    for (let b = a + 1; b < evaluated.length; b += 1) {
      const pa = evaluated[a]!.point.centre, pb = evaluated[b]!.point.centre;
      const distance = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
      if (Math.abs(pa[2] - pb[2]) > 200 || distance > 2000) continue;
      let joined = distance < 600;
      if (!joined) {
        const [small, large] = ringSets[a]!.size < ringSets[b]!.size ? [ringSets[a]!, ringSets[b]!] : [ringSets[b]!, ringSets[a]!];
        let common = 0;
        for (const node of small) if (large.has(node)) common += 1;
        joined = small.size > 0 && common > small.size * 0.3;
      }
      if (joined) parent[find(a)] = find(b);
    }
  }
  const groups = new Map<number, typeof evaluated>();
  evaluated.forEach((item, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), item]));

  const graph = session.graphs.survivor;
  const killerGraph = session.graphs.killer;
  const structures: LoopStructure[] = [];
  const isolated: string[] = [];
  const structureOfObject = new Map<string, number>();
  let counter = 0;
  for (const items of groups.values()) {
    const windows = items.filter((item) => item.point.kind === "window").length;
    const pallets = items.length - windows;
    const centre: Point3 = [0, 0, 0];
    for (const item of items) for (let k = 0; k < 3; k += 1) centre[k]! += item.point.centre[k]! / items.length;
    const withPallets = items.map((item) => item.evaluations[0]!);
    const withoutPallets = items.filter((item) => item.point.kind === "window").map((item) => item.evaluations[0]!);
    const best = [...withPallets].sort((a, b) => rank(b) - rank(a))[0];
    const bestWithout = [...withoutPallets].sort((a, b) => rank(b) - rank(a))[0];
    const bestItem = items.find((item) => item.evaluations[0] === best) ?? items[0]!;
    const type = structureType(windows, pallets, best?.ringLength ?? null, items.map((item) => item.point.hint));
    if (!bestItem.shape?.survivorRing) isolated.push(...items.map((item) => item.point.objectId));
    const classWithPallets = best?.loopClass ?? "dangerous";
    const classWithoutPallets = bestWithout?.loopClass ?? "dangerous";
    const index = structures.length;
    for (const item of items) structureOfObject.set(item.point.objectId, index);
    structures.push({
      id: `loop-${++counter}`,
      kind: type.kind,
      label: type.label,
      interactions: items.map((item) => item.point.objectId),
      windows,
      pallets,
      centre,
      level: sceneObjects.find((object) => object.id === items[0]!.point.objectId)?.level ?? null,
      ring: (bestItem.shape?.survivorRing?.nodes ?? []).filter((_, position) => position % 2 === 0).map((node) => [nodeX(graph, node), nodeY(graph, node), nodeZ(graph, node)] as Point3),
      killerShortcut: (bestItem.shape?.killerAround?.nodes ?? []).filter((_, position) => position % 2 === 0).map((node) => [nodeX(killerGraph, node), nodeY(killerGraph, node), nodeZ(killerGraph, node)] as Point3),
      evaluations: items.flatMap((item) => item.evaluations),
      classWithPallets,
      classWithoutPallets,
      palletDependent: pallets > 0 && (classWithPallets === "very-good" || classWithPallets === "good") && (classWithoutPallets === "situational" || classWithoutPallets === "dangerous"),
      openings: openings(session, centre, Math.max(400, (best?.ringLength ?? 1200) / (2 * Math.PI) + 400)),
      nearestStructure: null,
      hiddenShare: null,
      criteria: [],
    });
  }

  // Neighbours in one multi-source search: every node gets its nearest crossing; adjacent nodes of different
  // structures give the travel time between those structures.
  const sources: { node: number }[] = [];
  const sourceStructure: number[] = [];
  for (const point of points) {
    const owner = structureOfObject.get(point.objectId);
    if (owner === undefined || !point.survivor) continue;
    for (const node of [point.survivor.from, point.survivor.to]) { sources.push({ node }); sourceStructure.push(owner); }
  }
  if (sources.length) {
    const field = search(graph, sources, session.searchOptions(survivor, { maxCost: 30 }));
    const bestPair = new Map<number, { id: number; time: number }>();
    for (let node = 0; node < graph.nodeCount; node += 1) {
      const owner = field.source[node]!;
      if (owner < 0) continue;
      for (let direction = 0; direction < 8; direction += 2) {
        const next = graph.neighbor[node * 8 + direction]!;
        if (next === -1 || field.source[next]! < 0) continue;
        const a = sourceStructure[owner]!, b = sourceStructure[field.source[next]!]!;
        if (a === b) continue;
        const time = field.cost[node]! + field.cost[next]! + graph.spec.cellSize / survivor.speed;
        for (const [from, to] of [[a, b], [b, a]] as const) {
          const current = bestPair.get(from);
          if (!current || time < current.time) bestPair.set(from, { id: to, time });
        }
      }
    }
    for (const [index, pair] of bestPair) structures[index]!.nearestStructure = { id: structures[pair.id]!.id, time: pair.time };
  }

  // Lines of sight across the circuit (eyes 150 cm, torso 100 cm): share of opposite points hidden from each other.
  const occluders = session.occluders.opaque;
  for (const structure of structures) {
    if (!occluders || structure.ring.length < 8) continue;
    let hidden = 0, total = 0;
    const half = Math.floor(structure.ring.length / 2);
    for (let index = 0; index < half; index += Math.max(1, Math.floor(half / 12))) {
      const a = structure.ring[index]!, b = structure.ring[index + half]!;
      total += 1;
      if (!lineOfSight(occluders, [a[0], a[1], a[2] + 150], [b[0], b[1], b[2] + 100]).visible) hidden += 1;
    }
    structure.hiddenShare = total ? hidden / total : null;
  }

  for (const structure of structures) {
    const rule = TYPE_RULES.find((item) => item.kind === structure.kind)!;
    structure.criteria = [
      `Type « ${structure.label} » (indicatif) : ${rule.rule}`,
      `Classe avec palettes disponibles : ${LOOP_CLASS_LABELS[structure.classWithPallets]} ; sans palette : ${LOOP_CLASS_LABELS[structure.classWithoutPallets]}.`,
      structure.palletDependent ? "Dépend d'une palette : devient peu exploitable une fois la palette cassée." : "Ne dépend pas d'une palette pour sa classe.",
      structure.hiddenShare !== null ? `Points opposés du circuit sans ligne de vue : ${Math.round(structure.hiddenShare * 100)} % (feintes possibles quand c'est élevé).` : "Lignes de vue non évaluées (occultants non chargés).",
      structure.nearestStructure ? `Structure voisine à ${structure.nearestStructure.time.toFixed(1)} s de course.` : "Aucune structure voisine à moins de 30 s.",
      `${structure.openings} ouverture(s) autour de la structure.`,
    ];
  }
  structures.sort((a, b) => rank(b.evaluations[0]) - rank(a.evaluations[0]));
  return {
    structures,
    isolated,
    thresholds: LOOP_THRESHOLDS,
    leads,
    assumptions: [
      `Avance initiale du survivant : ${leads.low} à ${leads.high} m ; coup porté quand l'écart descend sous la portée de fente (${gameConstant("killer.attack.lunge_range")} m, valeur communautaire, fiabilité 5).`,
      "Le tueur prend toujours l'option la plus rapide (suivre le circuit, contourner, franchir ou casser) ; aucune feinte, aucun pouvoir, aucune erreur de joueur.",
      `Fenêtres : bloquées par l'Entité après ${gameConstant("window.vault_limit")} sauts en ${gameConstant("window.vault_reset")} s, pendant ${gameConstant("window.block_time")} s. Palettes : cassées dès que c'est l'option la plus rapide du tueur.`,
      "Soif de sang appliquée au fil du temps, remise à zéro quand le tueur casse une palette.",
      `Survivant en bonne santé : après le premier coup, récupération du tueur (${gameConstant("killer.attack.success_cooldown")} s) et sprint de ${gameConstant("survivor.post_hit_sprint_duration")} s.`,
      "Palette debout : le survivant passe puis la fait tomber ; l'étourdissement possible n'est pas compté.",
      `Classes (premier coup avec ${leads.low} m d'avance) : très favorable ≥ ${LOOP_THRESHOLDS.veryGood} s, favorable ≥ ${LOOP_THRESHOLDS.good} s, situationnel ≥ ${LOOP_THRESHOLDS.situational} s, dangereux en dessous. Ce sont des repères de lecture, pas des notes officielles.`,
    ],
  };
}

export function stateLabel(state: EvaluatedState): string {
  return { open: "fenêtre libre", available: "palette disponible", dropped: "palette tombée", destroyed: "palette détruite ou absente" }[state];
}
