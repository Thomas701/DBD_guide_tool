/**
 * Analysis session of one map variant: navigation graphs, occluders and the current scenario. Every tool (ruler,
 * ranges, lines of sight, heat maps, routes…) goes through this object, in the browser worker and in the tests.
 */
import type { NavLayerData } from "./nav-format.js";
import { buildNavGraph, nearestWalkable, nodeX, nodeY, nodeZ, type NavGraph } from "./nav-graph.js";
import { findPath, search, type PathSummary, type SearchOptions, type SearchResult } from "./pathfinding.js";
import { neutralModifiers, type Modifiers } from "./perk-modifiers.js";
import { carrierProfile, killerProfile, statusMultiplier, survivorProfile, type KillerChoice, type MovementProfile, type NavLayerId, type ProfileKind } from "./profiles.js";
import { applyScenario, defaultScenario, type AppliedScenario, type NavMeta, type Scenario } from "./scenario.js";
import { lineOfSight, type SightResult, type SpanField } from "./visibility.js";

export type Point3 = [number, number, number];

export interface SceneSummary {
  /** `hint`: names around the object (spawner, wall arrangement, actor class) used as structure hints. */
  objects: { id: string; category: string; position: number[]; level: string | null; hint?: string }[];
  potential: { category: string; position: number[] }[];
  levels: { id: string; label: string; minZ: number | null; maxZ: number | null }[];
}

export interface ScenarioModifiers {
  killer: Modifiers;
  carrying: Modifiers;
  survivor: Modifiers;
}

export type MeasureMode = "horizontal" | "3d" | "height" | "survivor" | "killer" | "carrier";

export interface MeasureSegment {
  from: Point3;
  to: Point3;
  horizontal: number;
  length3d: number;
  height: number;
  /** Path for travel modes (scene points). */
  path: Point3[] | null;
  /** Interaction edges used (travel modes). */
  edges: { kind: string; cost: number }[];
  reachable: boolean;
}

export interface MeasureResult {
  mode: MeasureMode;
  segments: MeasureSegment[];
  /** Totals in cm. */
  horizontal: number;
  length3d: number;
  height: number;
  /** Shown distance for the mode (cm): horizontal, 3D, height difference or travelled distance. */
  distance: number;
  /** Closed polygon (horizontal projection): area in m², perimeter in cm. */
  area: number | null;
  perimeter: number | null;
  /** Seconds for each profile: along its own path for travel modes, straight line otherwise. */
  times: Record<ProfileKind, number | null>;
  speeds: Record<ProfileKind, number>;
  unreachable: number;
  assumptions: string[];
}

export type RangeKind = "geometric" | "travel" | "sight";

export interface RangeRequest {
  centre: Point3;
  kind: RangeKind;
  /** Distance limit (cm) or time limit (s) for travel ranges. */
  limit: { type: "distance" | "time"; value: number };
  profile: ProfileKind;
  /** Geometric ranges: spherical (3D) or cylindrical (horizontal). */
  spherical?: boolean;
  /** Sight ranges: eye height above the floor at the centre and target height (cm). */
  eyeHeight?: number;
  targetHeight?: number;
}

export interface NodeValues {
  layer: NavLayerId;
  /** One value per node of the layer, NaN when outside the result. */
  values: Float32Array;
  /** Count of nodes with a value. */
  count: number;
  /** Area covered (m²). */
  area: number;
}

export class AnalysisSession {
  readonly graphs: Record<NavLayerId, NavGraph>;
  scenario: Scenario;
  killer: KillerChoice;
  /** Perk effects resolved by the viewer: killer (chase), carrying killer, survivor. */
  modifiers: ScenarioModifiers = { killer: neutralModifiers(), carrying: neutralModifiers(), survivor: neutralModifiers() };
  private opaque: SpanField | null = null;
  private soft: SpanField | null = null;
  private applied = new Map<string, AppliedScenario>();

  constructor(layers: readonly NavLayerData[], readonly meta: NavMeta, readonly scene: SceneSummary, killer: KillerChoice) {
    const graphs: Partial<Record<NavLayerId, NavGraph>> = {};
    for (const layer of layers) {
      const role = meta.roles[layer.role as NavLayerId];
      if (role) graphs[layer.role as NavLayerId] = buildNavGraph(layer.spans, role);
    }
    if (!graphs.survivor || !graphs.killer) throw new Error("Couches de navigation incomplètes.");
    this.graphs = graphs as Record<NavLayerId, NavGraph>;
    this.killer = killer;
    this.scenario = defaultScenario(meta.mapId, meta.seed, killer.code);
    for (const layer of ["survivor", "killer"] as const) this.graphs[layer].playable = playArea(this.graphs[layer], meta, layer);
  }

  setScenario(scenario: Scenario, killer: KillerChoice, modifiers?: ScenarioModifiers): void {
    this.scenario = scenario;
    this.killer = killer;
    if (modifiers) this.modifiers = modifiers;
    this.applied.clear();
  }

  setOccluders(opaque: SpanField, soft: SpanField | null): void {
    this.opaque = opaque;
    this.soft = soft;
  }

  get hasOccluders(): boolean {
    return this.opaque !== null;
  }

  get occluders(): { opaque: SpanField | null; soft: SpanField | null } {
    return { opaque: this.opaque, soft: this.soft };
  }

  profile(kind: ProfileKind): MovementProfile {
    const survivor = this.scenario.survivor;
    const killer = this.scenario.killer;
    if (kind === "survivor") return survivorProfile({ vault: survivor.vault, speedMultiplier: statusMultiplier(survivor.hastePercent, survivor.hinderedPercent), modifiers: this.modifiers.survivor });
    if (kind === "killer") return killerProfile(this.killer, { speedMultiplier: statusMultiplier(killer.hastePercent, killer.hinderedPercent), modifiers: this.modifiers.killer });
    return carrierProfile(this.killer, { speedMultiplier: statusMultiplier(killer.hastePercent, killer.hinderedPercent), modifiers: this.modifiers.carrying });
  }

  /** Scenario obstacles and links for a profile (cached until the scenario changes). */
  appliedFor(profile: MovementProfile): AppliedScenario {
    const key = `${profile.layer}:${profile.id}`;
    let applied = this.applied.get(key);
    if (!applied) {
      applied = applyScenario(this.meta, profile.layer, this.graphs[profile.layer].nodeCount, this.scenario, profile);
      this.applied.set(key, applied);
    }
    return applied;
  }

  searchOptions(profile: MovementProfile, extra: Partial<SearchOptions> = {}): SearchOptions {
    const applied = this.appliedFor(profile);
    return { costs: profile.costs, links: applied.links, blocked: applied.blocked, ...extra };
  }

  /** Nearest usable node of the profile's layer (not blocked by the scenario), or −1. */
  snap(point: readonly number[], layer: NavLayerId, maxDistance = 250, profile?: MovementProfile): number {
    const graph = this.graphs[layer];
    const node = nearestWalkable(graph, point[0]!, point[1]!, point[2]!, maxDistance);
    if (node === -1 || !profile) return node;
    const blocked = this.appliedFor(profile).blocked;
    if (!blocked[node]) return node;
    // Blocked by a dynamic obstacle: closest free node around.
    let best = -1;
    let bestDistance = Infinity;
    const radius = Math.ceil(maxDistance / graph.spec.cellSize);
    const cx = graph.column[node]! % graph.spec.width;
    const cy = Math.floor(graph.column[node]! / graph.spec.width);
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= graph.spec.width || y >= graph.spec.height) continue;
        const column = y * graph.spec.width + x;
        for (let other = graph.spans.columnStart[column]!; other < graph.spans.columnStart[column + 1]!; other += 1) {
          if (!graph.walkable[other] || blocked[other]) continue;
          const distance = Math.hypot(dx, dy) + Math.abs(graph.spans.floor[other]! - graph.spans.floor[node]!) / graph.spec.cellSize;
          if (distance < bestDistance) { bestDistance = distance; best = other; }
        }
      }
    }
    return best;
  }

  nodePoint(layer: NavLayerId, node: number): Point3 {
    const graph = this.graphs[layer];
    return [nodeX(graph, node), nodeY(graph, node), nodeZ(graph, node)];
  }

  /** Fastest path for a profile between two scene points. */
  travel(from: readonly number[], to: readonly number[], kind: ProfileKind): (PathSummary & { profile: MovementProfile }) | null {
    const profile = this.profile(kind);
    const start = this.snap(from, profile.layer, 250, profile);
    const end = this.snap(to, profile.layer, 250, profile);
    if (start === -1 || end === -1) return null;
    const path = findPath(this.graphs[profile.layer], start, end, this.searchOptions(profile));
    return path ? { ...path, profile } : null;
  }

  /** Ruler: successive points, optionally closed (area, perimeter, loop length). */
  measure(points: readonly Point3[], mode: MeasureMode, closed = false): MeasureResult {
    const pairs: [Point3, Point3][] = [];
    for (let index = 1; index < points.length; index += 1) pairs.push([points[index - 1]!, points[index]!]);
    if (closed && points.length >= 3) pairs.push([points[points.length - 1]!, points[0]!]);
    const kinds: ProfileKind[] = ["survivor", "killer", "carrier"];
    const profiles = Object.fromEntries(kinds.map((kind) => [kind, this.profile(kind)])) as Record<ProfileKind, MovementProfile>;
    const travelMode = mode === "survivor" || mode === "killer" || mode === "carrier";
    const segments: MeasureSegment[] = [];
    const times: Record<ProfileKind, number | null> = { survivor: 0, killer: 0, carrier: 0 };
    let unreachable = 0;
    for (const [from, to] of pairs) {
      const horizontal = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const height = to[2] - from[2];
      const length3d = Math.hypot(horizontal, height);
      let path: Point3[] | null = null;
      let edges: { kind: string; cost: number }[] = [];
      let reachable = true;
      let shownHorizontal = horizontal;
      let shown3d = length3d;
      if (travelMode) {
        // Each profile follows its own fastest path; the drawn one is the path of the chosen mode.
        for (const kind of kinds) {
          const result = this.travel(from, to, kind);
          if (kind === mode) {
            if (result) {
              path = result.points.map((point) => [point.x, point.y, point.z]);
              edges = result.edges.map((edge) => ({ kind: edge.kind, cost: edge.cost }));
              shownHorizontal = result.horizontal;
              shown3d = result.length3d;
            } else {
              reachable = false;
              unreachable += 1;
            }
          }
          times[kind] = result && times[kind] !== null ? times[kind]! + result.time : null;
        }
      } else {
        for (const kind of kinds) times[kind] = times[kind]! + horizontal / profiles[kind].speed;
      }
      segments.push({ from, to, horizontal: shownHorizontal, length3d: shown3d, height, path, edges, reachable });
    }
    const horizontal = segments.reduce((sum, segment) => sum + segment.horizontal, 0);
    const length3d = segments.reduce((sum, segment) => sum + segment.length3d, 0);
    const height = points.length >= 2 ? points[points.length - 1]![2] - points[0]![2] : 0;
    let area: number | null = null;
    let perimeter: number | null = null;
    if (closed && points.length >= 3) {
      let twice = 0;
      for (let index = 0; index < points.length; index += 1) {
        const a = points[index]!;
        const b = points[(index + 1) % points.length]!;
        twice += a[0] * b[1] - b[0] * a[1];
      }
      area = Math.abs(twice) / 2 / 10000;
      perimeter = pairs.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    }
    const distance = mode === "height" ? Math.abs(height) : mode === "3d" ? length3d : horizontal;
    const assumptions = travelMode
      ? [...profiles[mode].assumptions, "Points rattachés au sol praticable le plus proche (2,5 m au plus)."]
      : ["Distance géométrique : obstacles ignorés ; temps = distance horizontale / vitesse de base."];
    return { mode, segments, horizontal, length3d, height, distance, area, perimeter, times, speeds: { survivor: profiles.survivor.speed, killer: profiles.killer.speed, carrier: profiles.carrier.speed }, unreachable, assumptions };
  }

  /** Nodes inside a range around a point. */
  range(request: RangeRequest): NodeValues {
    const profile = this.profile(request.profile);
    const layer = profile.layer;
    const graph = this.graphs[layer];
    const values = new Float32Array(graph.nodeCount).fill(NaN);
    const [cx, cy, cz] = request.centre;
    if (request.kind === "travel") {
      const start = this.snap(request.centre, layer, 250, profile);
      if (start !== -1) {
        const byDistance = request.limit.type === "distance";
        const options = this.searchOptions(profile, { maxCost: byDistance ? request.limit.value / profile.speed : request.limit.value });
        const result = search(graph, [{ node: start }], options);
        for (let node = 0; node < graph.nodeCount; node += 1) {
          const cost = result.cost[node]!;
          if (Number.isFinite(cost)) values[node] = byDistance ? cost * profile.speed : cost;
        }
      }
    } else {
      const radius = request.limit.type === "distance" ? request.limit.value : request.limit.value * profile.speed;
      const standing = request.kind === "sight" ? this.snap(request.centre, layer, 250) : -1;
      const eye = (standing >= 0 ? nodeZ(graph, standing) : cz) + (request.eyeHeight ?? 0);
      const target = request.targetHeight ?? 100;
      const x0 = Math.max(0, Math.floor((cx - radius - graph.spec.originX) / graph.spec.cellSize));
      const x1 = Math.min(graph.spec.width - 1, Math.floor((cx + radius - graph.spec.originX) / graph.spec.cellSize));
      const y0 = Math.max(0, Math.floor((cy - radius - graph.spec.originY) / graph.spec.cellSize));
      const y1 = Math.min(graph.spec.height - 1, Math.floor((cy + radius - graph.spec.originY) / graph.spec.cellSize));
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const column = y * graph.spec.width + x;
          for (let node = graph.spans.columnStart[column]!; node < graph.spans.columnStart[column + 1]!; node += 1) {
            if (!graph.walkable[node]) continue;
            const px = nodeX(graph, node), py = nodeY(graph, node), pz = nodeZ(graph, node);
            const flat = Math.hypot(px - cx, py - cy);
            const distance = request.spherical ? Math.hypot(flat, pz - cz) : flat;
            if (distance > radius) continue;
            if (request.kind === "sight") {
              if (!this.opaque) continue;
              if (!lineOfSight(this.opaque, [cx, cy, eye], [px, py, pz + target], null).visible) continue;
            }
            values[node] = distance;
          }
        }
      }
    }
    return summariseValues(layer, graph, values);
  }

  sight(a: Point3, b: Point3): SightResult | null {
    if (!this.opaque) return null;
    return lineOfSight(this.opaque, a, b, this.soft);
  }

  /**
   * Visibility from an observer: 0 = hidden, 1 = visible, 2 = visible through foliage (hidden to the eye, not to
   * a trace). Targets are the walkable floors of the survivor layer at `targetHeight`.
   */
  viewshed(observerPoint: Point3, eyeHeight: number, targetHeight: number, radius: number): NodeValues {
    let observer = observerPoint;
    const graph = this.graphs.survivor;
    const values = new Float32Array(graph.nodeCount).fill(NaN);
    if (!this.opaque) return summariseValues("survivor", graph, values);
    // The observer stands on the nearest walkable floor (a click may land on an object or inside a solid).
    const standing = this.snap(observer, "survivor", 250);
    if (standing >= 0) observer = this.nodePoint("survivor", standing);
    const eye: Point3 = [observer[0], observer[1], observer[2] + eyeHeight];
    const x0 = Math.max(0, Math.floor((observer[0] - radius - graph.spec.originX) / graph.spec.cellSize));
    const x1 = Math.min(graph.spec.width - 1, Math.floor((observer[0] + radius - graph.spec.originX) / graph.spec.cellSize));
    const y0 = Math.max(0, Math.floor((observer[1] - radius - graph.spec.originY) / graph.spec.cellSize));
    const y1 = Math.min(graph.spec.height - 1, Math.floor((observer[1] + radius - graph.spec.originY) / graph.spec.cellSize));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const column = y * graph.spec.width + x;
        for (let node = graph.spans.columnStart[column]!; node < graph.spans.columnStart[column + 1]!; node += 1) {
          if (!graph.walkable[node]) continue;
          const px = nodeX(graph, node), py = nodeY(graph, node), pz = nodeZ(graph, node);
          if (Math.hypot(px - observer[0], py - observer[1]) > radius) continue;
          const result = lineOfSight(this.opaque, eye, [px, py, pz + targetHeight], this.soft);
          values[node] = !result.visible ? 0 : result.foliage > 40 ? 2 : 1;
        }
      }
    }
    return summariseValues("survivor", graph, values);
  }

  /** Node positions of a layer (scene frame, cm) and the walkable flag, for rendering per-node results. */
  layerGeometry(layer: NavLayerId): { positions: Float32Array; walkable: Uint8Array } {
    const graph = this.graphs[layer];
    const positions = new Float32Array(graph.nodeCount * 3);
    for (let node = 0; node < graph.nodeCount; node += 1) {
      positions[node * 3] = nodeX(graph, node);
      positions[node * 3 + 1] = nodeY(graph, node);
      positions[node * 3 + 2] = nodeZ(graph, node);
    }
    return { positions, walkable: graph.walkable };
  }

  /** Multi-source search for heat maps (reverse = time to reach the sources). */
  field(layer: NavLayerId, sources: { node: number; cost?: number }[], profile: MovementProfile, direction: "forward" | "reverse", maxCost?: number): SearchResult {
    return search(this.graphs[layer], sources, this.searchOptions(profile, { direction, ...(maxCost !== undefined ? { maxCost } : {}) }));
  }
}

export function summariseValues(layer: NavLayerId, graph: NavGraph, values: Float32Array): NodeValues {
  let count = 0;
  for (const value of values) if (!Number.isNaN(value)) count += 1;
  return { layer, values, count, area: count * (graph.spec.cellSize / 100) ** 2 };
}

/**
 * Play area of a layer: nodes reachable from the largest area with the exit gates closed (their barrier nodes are
 * cut). The corridors beyond the gates and the strips outside the perimeter are left out.
 */
export function playArea(graph: NavGraph, meta: NavMeta, layer: NavLayerId): Uint8Array {
  const cut = new Uint8Array(graph.nodeCount);
  for (const object of meta.dynamicObjects) if (object.category === "exitGate") for (const node of object.states.closed?.[layer] ?? []) cut[node] = 1;
  const label = new Int32Array(graph.nodeCount).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < graph.nodeCount; start += 1) {
    if (!graph.walkable[start] || cut[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const node = stack.pop()!;
      size += 1;
      for (let direction = 0; direction < 8; direction += 2) {
        const next = graph.neighbor[node * 8 + direction]!;
        if (next === -1 || !graph.walkable[next] || cut[next] || label[next] !== -1) continue;
        label[next] = id;
        stack.push(next);
      }
    }
    sizes.push(size);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  const playable = new Uint8Array(graph.nodeCount);
  for (let node = 0; node < graph.nodeCount; node += 1) if (label[node] === main) playable[node] = 1;
  return playable;
}
