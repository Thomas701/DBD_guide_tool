/**
 * Scenario: the configuration studied by the user (object states, characters, perks…), shared by every analysis.
 *
 * The procedural generation is never assumed to match a real match: every object carries its origin
 * ("present in this seed", "potential location", "set by the user") and unknown states stay unknown until the
 * analysis mode decides how to treat them (favorable / prudent / custom).
 */
import type { MovementProfile, NavLayerId } from "./profiles.js";
import type { SearchLink } from "./pathfinding.js";

export const SCENARIO_VERSION = 1;

export type PalletState = "available" | "dropped" | "destroyed" | "absent" | "unknown";
export type GeneratorState = "present" | "absent" | "unrepaired" | "repairing" | "completed";
export type HookState = "available" | "unavailable" | "destroyed" | "sabotaged";
export type WindowState = "open" | "blocked";
export type WallState = "intact" | "destroyed";
export type GateState = "closed" | "open";
export type ObjectState = PalletState | GeneratorState | HookState | WindowState | WallState | GateState;
export type AnalysisMode = "favorable" | "prudent" | "custom";
export type HealthState = "healthy" | "injured" | "deepWound" | "dying";

export const OBJECT_STATES: Record<string, { state: ObjectState; label: string }[]> = {
  pallet: [
    { state: "available", label: "Disponible" },
    { state: "dropped", label: "Tombée" },
    { state: "destroyed", label: "Détruite" },
    { state: "absent", label: "Absente" },
    { state: "unknown", label: "État inconnu" },
  ],
  generator: [
    { state: "present", label: "Présent" },
    { state: "absent", label: "Absent" },
    { state: "unrepaired", label: "Non réparé" },
    { state: "repairing", label: "En cours de réparation" },
    { state: "completed", label: "Terminé" },
  ],
  hook: [
    { state: "available", label: "Disponible" },
    { state: "unavailable", label: "Indisponible" },
    { state: "destroyed", label: "Détruit" },
    { state: "sabotaged", label: "Saboté temporairement" },
  ],
  vault: [
    { state: "open", label: "Libre" },
    { state: "blocked", label: "Bloquée (Entité)" },
  ],
  breakable: [
    { state: "intact", label: "Intact" },
    { state: "destroyed", label: "Détruit" },
  ],
  exitGate: [
    { state: "closed", label: "Fermée" },
    { state: "open", label: "Ouverte" },
  ],
};

export const DEFAULT_STATES: Record<string, ObjectState> = {
  pallet: "available",
  generator: "unrepaired",
  hook: "available",
  vault: "open",
  breakable: "intact",
  exitGate: "closed",
};

export interface CharacterSetup {
  /** Scene-frame position (cm), or null when not placed. */
  position: [number, number, number] | null;
  perks: string[];
  addons: string[];
  hastePercent: number;
  hinderedPercent: number;
}

export interface Scenario {
  version: number;
  mapId: string;
  seed: number;
  name: string;
  /** Object id → state chosen by the user (absent = default state of the variant). */
  objects: Record<string, ObjectState>;
  /** Potential locations promoted to "present" by the user (index in scene.potential). */
  addedPotential: number[];
  /** Repair progress of generators (object id → 0–100 %), for the "repairing" state. */
  generatorProgress?: Record<string, number>;
  /** Generators regressing after being damaged (object ids). */
  regressing?: string[];
  survivor: CharacterSetup & { health: HealthState; vault: "fast" | "medium" | "slow" };
  killer: CharacterSetup & { code: string };
  hatch: { position: [number, number, number]; confirmed: boolean } | null;
  basementObjectId: string | null;
  mode: AnalysisMode;
}

export function defaultScenario(mapId: string, seed: number, killerCode = "k01"): Scenario {
  return {
    version: SCENARIO_VERSION,
    mapId,
    seed,
    name: "Scénario",
    objects: {},
    addedPotential: [],
    survivor: { position: null, perks: [], addons: [], hastePercent: 0, hinderedPercent: 0, health: "healthy", vault: "fast" },
    killer: { position: null, perks: [], addons: [], hastePercent: 0, hinderedPercent: 0, code: killerCode },
    hatch: null,
    basementObjectId: null,
    mode: "custom",
  };
}

/**
 * « Playable version » of a variant whose export placed fewer generators than a standard trial: unused generator
 * locations declared by the tiles are promoted (hypothetical objects) until `count` generators are present, each
 * time the location farthest (horizontally) from the generators already there — the generation spreads them out.
 * Returns the potential indices to add (empty when nothing is missing or no location is left). Deterministic.
 */
export function playableGeneratorAdditions(
  objects: readonly { id: string; category: string; position: readonly number[] }[],
  potential: readonly { category: string; position: readonly number[]; realized: number | null }[],
  scenario: Scenario,
  count: number,
): number[] {
  const chosen: (readonly number[])[] = objects.filter((object) => object.category === "generator" && effectiveState(scenario, object) !== "absent").map((object) => object.position);
  for (const index of scenario.addedPotential) if (potential[index]?.category === "generator") chosen.push(potential[index]!.position);
  const candidates = potential.map((point, index) => ({ point, index })).filter(({ point, index }) => point.category === "generator" && point.realized === null && !scenario.addedPotential.includes(index));
  const added: number[] = [];
  const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
  while (chosen.length < count && candidates.length) {
    let best = 0;
    let bestScore = -Infinity;
    if (!chosen.length) {
      // No generator at all: start from the location closest to the centre of the candidates.
      const centre = [0, 1].map((axis) => candidates.reduce((sum, { point }) => sum + point.position[axis]!, 0) / candidates.length);
      candidates.forEach(({ point }, index) => { const score = -distance(point.position, centre); if (score > bestScore) { bestScore = score; best = index; } });
    } else {
      candidates.forEach(({ point }, index) => {
        const score = Math.min(...chosen.map((position) => distance(point.position, position)));
        if (score > bestScore) { bestScore = score; best = index; }
      });
    }
    const [picked] = candidates.splice(best, 1);
    chosen.push(picked!.point.position);
    added.push(picked!.index);
  }
  return added;
}

/** Navigation metadata written by scripts/maps/build-nav.mjs (nav.json). */
export interface NavMeta {
  schemaVersion: number;
  mapId: string;
  seed: number;
  grid: { originX: number; originY: number; width: number; height: number; cellSize: number };
  roles: Record<NavLayerId, { pawnProfile: string; radius: number; height: number; stepHeight: number }>;
  rules: string[];
  dynamicObjects: { id: string; objectId: string | null; category: string; path: string; states: Record<string, Record<NavLayerId, number[]>>; lever?: { position: number[]; nodes: Record<NavLayerId, number> } }[];
  links: { id: string; objectId: string; category: string; layer: NavLayerId; from: number; to: number; centre: number[]; axis: number[]; width: number }[];
  anchors: { objects: Record<string, Record<NavLayerId, number>>; potential: Record<NavLayerId, number>[] };
  stats: Record<NavLayerId, { nodes: number; walkableNodes: number; walkableArea: number; mainComponentArea: number; isolatedArea: number; components: number; drops: number; triangles: number }>;
  warnings: string[];
  counts: Record<string, unknown>;
  source?: { collision?: string; build?: unknown; package?: string };
}

export interface SceneObjectRef {
  id: string;
  category: string;
  position: number[];
}

/** State of an object in the scenario, with the analysis mode applied to unknown pallets. */
export function effectiveState(scenario: Scenario, object: { id: string; category: string }): ObjectState {
  const chosen = scenario.objects[object.id] ?? DEFAULT_STATES[object.category] ?? "available";
  if (object.category === "pallet" && chosen === "unknown") return scenario.mode === "prudent" ? "absent" : "available";
  return chosen;
}

export interface AppliedScenario {
  /** 1 = node blocked by a dynamic obstacle in this layer. */
  blocked: Uint8Array;
  links: SearchLink[];
  /** Human-readable notes on what was applied. */
  notes: string[];
}

/**
 * Dynamic obstacles and interaction links of `layer` for a movement profile:
 * - pallet up: no obstacle (see below); dropped: its fallen volume blocks, survivors vault it, killers break it
 *   (the link costs the break time, then the passage is free); destroyed / absent: nothing;
 * - window: vault link (survivor / killer times), removed when blocked by the Entity or for a carrying killer;
 * - breakable wall: intact blocks, killers break through; destroyed: free;
 * - exit gate: closed blocks, open: free.
 */
/**
 * Nodes of `layer` blocked by the dynamic objects in their scenario state (dropped pallets, intact breakable walls,
 * closed exit gates). Shared by the analyses and by the viewer's walk mode.
 */
export function dynamicObstacles(meta: NavMeta, layer: NavLayerId, nodeCount: number, scenario: Scenario): Uint8Array {
  const blocked = new Uint8Array(nodeCount);
  for (const object of meta.dynamicObjects) {
    const state = effectiveState(scenario, { id: object.objectId ?? object.id, category: object.category });
    let geometry: string | null = null;
    // A standing pallet does not block the passage in the game; its "up" volume (BlockAll box inside the gap) would
    // close it once widened by the capsule radius, so only the fallen pallet is an obstacle.
    if (object.category === "pallet") geometry = state === "dropped" ? "down" : null;
    else if (object.category === "breakable") geometry = state === "intact" ? "intact" : "destroyed";
    else if (object.category === "exitGate") geometry = state === "open" ? null : "closed";
    for (const node of (geometry ? object.states[geometry]?.[layer] : null) ?? []) blocked[node] = 1;
  }
  return blocked;
}

export function applyScenario(meta: NavMeta, layer: NavLayerId, nodeCount: number, scenario: Scenario, profile: MovementProfile): AppliedScenario {
  const blocked = dynamicObstacles(meta, layer, nodeCount, scenario);
  const links: SearchLink[] = [];
  const notes: string[] = [];
  const objectInfo = new Map(meta.dynamicObjects.map((object) => [object.id, object]));
  for (const link of meta.links) {
    if (link.layer !== layer) continue;
    const object = objectInfo.get(link.objectId);
    const category = link.category;
    const state = effectiveState(scenario, { id: object?.objectId ?? link.objectId, category });
    let cost: number | null = null;
    let kind = category;
    if (category === "vault") {
      if (state === "blocked") continue;
      cost = profile.interactions.windowVault;
      kind = "window";
    } else if (category === "pallet") {
      if (state !== "dropped") continue;
      if (profile.kind === "survivor") { cost = profile.interactions.palletVault; kind = "pallet-vault"; }
      else { cost = profile.interactions.palletBreak; kind = "pallet-break"; }
    } else if (category === "breakable") {
      if (state !== "intact") continue;
      cost = profile.interactions.wallBreak;
      kind = "wall-break";
    }
    if (cost === null) continue;
    links.push({ from: link.from, to: link.to, cost, kind, id: link.objectId });
    links.push({ from: link.to, to: link.from, cost, kind, id: link.objectId });
  }
  // Link endpoints are never blocked by the obstacle they cross.
  for (const link of links) { blocked[link.from] = 0; blocked[link.to] = 0; }
  const dropped = meta.dynamicObjects.filter((object) => object.category === "pallet" && effectiveState(scenario, { id: object.objectId ?? object.id, category: "pallet" }) === "dropped").length;
  if (dropped) notes.push(`${dropped} palette(s) tombée(s)`);
  return { blocked, links, notes };
}

/** Constraint checks: configurations the known generation rules cannot produce are flagged as hypothetical. */
export function hypotheticalReasons(scenario: Scenario, objects: readonly SceneObjectRef[], potential: readonly { category: string }[], limits: { generators: number; hooksMax?: number | null }): string[] {
  const reasons: string[] = [];
  const present = (category: string) => objects.filter((object) => object.category === category && !["absent"].includes(effectiveState(scenario, object))).length
    + scenario.addedPotential.filter((index) => potential[index]?.category === category).length;
  const generators = present("generator");
  if (generators !== limits.generators) reasons.push(`${generators} générateur(s) au lieu de ${limits.generators} dans une partie standard.`);
  const completed = objects.filter((object) => object.category === "generator" && effectiveState(scenario, object) === "completed").length;
  if (completed >= limits.generators) reasons.push("Tous les générateurs sont terminés : les portes seraient alimentées.");
  if (limits.hooksMax && present("hook") > limits.hooksMax) reasons.push(`Plus de crochets (${present("hook")}) que la limite de génération (${limits.hooksMax}).`);
  const basements = objects.filter((object) => object.category === "basement").length;
  if (scenario.basementObjectId && !objects.some((object) => object.id === scenario.basementObjectId)) reasons.push("Emplacement de cave inconnu dans cette variante.");
  if (basements === 0 && scenario.basementObjectId) reasons.push("Aucune cave dans cette variante.");
  if (scenario.hatch && !scenario.hatch.confirmed) reasons.push("Trappe : emplacement potentiel, non confirmé.");
  return reasons;
}

/** Compact, URL-safe encoding of a scenario for sharing (JSON → UTF-8 → base64url). */
export function encodeScenario(scenario: Scenario): string {
  const bytes = new TextEncoder().encode(JSON.stringify(scenario));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeScenario(text: string): Scenario | null {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<Scenario>;
    if (value.version !== SCENARIO_VERSION || typeof value.mapId !== "string" || typeof value.seed !== "number") return null;
    const base = defaultScenario(value.mapId, value.seed, value.killer?.code ?? "k01");
    return {
      ...base,
      ...value,
      objects: typeof value.objects === "object" && value.objects ? value.objects : {},
      addedPotential: Array.isArray(value.addedPotential) ? value.addedPotential.filter((item) => Number.isInteger(item)) : [],
      survivor: { ...base.survivor, ...(value.survivor ?? {}) },
      killer: { ...base.killer, ...(value.killer ?? {}) },
    } as Scenario;
  } catch {
    return null;
  }
}
