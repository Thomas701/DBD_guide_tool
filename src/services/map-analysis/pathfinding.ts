/**
 * Shared search engine: every distance, time, path, reachable area and heat map goes through `search()`.
 *
 * Moves: 16 directions (8 neighbours + knight moves, valid only when both grid paths around them are free), cost =
 * horizontal length / speed. The worst-case overestimate of a straight line in open ground is 2.7 % (directions
 * between two allowed angles); returned paths are shortened afterwards by line-of-walk checks (any-angle).
 * Extra edges: drops (one-way, profile-dependent cost) and interaction links (vaults, pallet breaks…).
 */
import { DIRECTIONS, MinHeap, nodeX, nodeY, nodeZ, type NavGraph } from "./nav-graph.js";

export interface SearchLink {
  from: number;
  to: number;
  /** Seconds. */
  cost: number;
  kind: string;
  id: string;
}

export interface MovementCosts {
  /** cm/s. */
  speed: number;
  /** Seconds lost by a drop of `height` cm (fall + landing); null = drops not allowed. */
  dropCost: ((height: number) => number) | null;
}

export interface SearchOptions {
  costs: MovementCosts;
  links?: readonly SearchLink[];
  /** 1 = node unusable (dynamic obstacles of the scenario). */
  blocked?: Uint8Array | null;
  /** "reverse" computes the cost to reach the sources (edges followed backwards). */
  direction?: "forward" | "reverse";
  /** Stop expanding beyond this cost (seconds). */
  maxCost?: number;
  /** Stop when this node is settled (point-to-point). */
  target?: number;
  /** A* heuristic towards `target` (seconds); enabled with a target unless false. */
  heuristic?: boolean;
}

export interface SearchSource {
  node: number;
  cost?: number;
}

export interface SearchResult {
  cost: Float32Array;
  /** Previous node on the best path (−1 at sources). */
  parent: Int32Array;
  /** How the node was reached: −1 grid move, ≥ 0 link index, ≤ −2 drop index (−2 − i). */
  via: Int32Array;
  /** Index (in the sources array) of the source the best path comes from. */
  source: Int32Array;
  settled: number;
}

/** Knight moves as (orthogonal direction, diagonal direction) pairs. */
const KNIGHTS: readonly (readonly [number, number])[] = [[0, 1], [2, 1], [2, 3], [4, 3], [4, 5], [6, 5], [6, 7], [0, 7]];

export function usable(graph: NavGraph, node: number, blocked: Uint8Array | null | undefined): boolean {
  return node !== -1 && graph.walkable[node] === 1 && !(blocked && blocked[node]);
}

export function search(graph: NavGraph, sources: readonly SearchSource[], options: SearchOptions): SearchResult {
  const count = graph.nodeCount;
  const cost = new Float32Array(count).fill(Infinity);
  const parent = new Int32Array(count).fill(-1);
  const via = new Int32Array(count).fill(-1);
  const source = new Int32Array(count).fill(-1);
  const blocked = options.blocked ?? null;
  const reverse = options.direction === "reverse";
  const maxCost = options.maxCost ?? Infinity;
  const target = options.target ?? -1;
  const cellCost = graph.spec.cellSize / options.costs.speed;
  const diagonalCost = cellCost * Math.SQRT2;
  const knightCost = cellCost * Math.sqrt(5);
  const useHeuristic = target !== -1 && options.heuristic !== false;
  const tx = target !== -1 ? nodeX(graph, target) : 0;
  const ty = target !== -1 ? nodeY(graph, target) : 0;
  const heuristic = (node: number) => (useHeuristic ? Math.hypot(nodeX(graph, node) - tx, nodeY(graph, node) - ty) / options.costs.speed : 0);

  // Extra edges indexed by their start node in the search direction.
  const links = options.links ?? [];
  const extraStart = new Map<number, number[]>();
  links.forEach((link, index) => {
    const from = reverse ? link.to : link.from;
    const list = extraStart.get(from);
    if (list) list.push(index); else extraStart.set(from, [index]);
  });
  const drops = options.costs.dropCost ? graph.drops : [];
  const dropStart = new Map<number, number[]>();
  drops.forEach((drop, index) => {
    const from = reverse ? drop.to : drop.from;
    const list = dropStart.get(from);
    if (list) list.push(index); else dropStart.set(from, [index]);
  });

  const heap = new MinHeap(4096);
  sources.forEach((entry, index) => {
    if (!usable(graph, entry.node, blocked)) return;
    const start = entry.cost ?? 0;
    if (start < cost[entry.node]!) {
      cost[entry.node] = start;
      source[entry.node] = index;
      heap.push(entry.node, start + heuristic(entry.node));
    }
  });

  const done = new Uint8Array(count);
  let settled = 0;
  const relax = (from: number, to: number, step: number, how: number) => {
    if (!usable(graph, to, blocked)) return;
    const next = cost[from]! + step;
    if (next >= cost[to]! || next > maxCost) return;
    cost[to] = next;
    parent[to] = from;
    via[to] = how;
    source[to] = source[from]!;
    heap.push(to, next + heuristic(to));
  };
  while (heap.size) {
    const node = heap.pop();
    if (done[node]) continue;
    done[node] = 1;
    settled += 1;
    if (node === target) break;
    const base = node * 8;
    for (let direction = 0; direction < 8; direction += 1) {
      const next = graph.neighbor[base + direction]!;
      if (next === -1) continue;
      if (direction % 2 === 1) {
        // Diagonal: both orthogonal cells must be usable too (the capsule passes between them).
        const a = graph.neighbor[base + direction - 1]!;
        const b = graph.neighbor[base + ((direction + 1) % 8)]!;
        if (!usable(graph, a, blocked) || !usable(graph, b, blocked)) continue;
        relax(node, next, diagonalCost, -1);
      } else {
        relax(node, next, cellCost, -1);
      }
    }
    for (const [orthogonal, diagonal] of KNIGHTS) {
      const a = graph.neighbor[base + orthogonal]!;
      const b = graph.neighbor[base + diagonal]!;
      if (!usable(graph, a, blocked) || !usable(graph, b, blocked)) continue;
      const viaA = graph.neighbor[a * 8 + diagonal]!;
      const viaB = graph.neighbor[b * 8 + orthogonal]!;
      if (viaA === -1 || viaA !== viaB) continue;
      // The diagonal step from a must itself be valid (its two orthogonal cells usable).
      const side1 = graph.neighbor[a * 8 + ((diagonal + 7) % 8)]!;
      const side2 = graph.neighbor[a * 8 + ((diagonal + 1) % 8)]!;
      if (!usable(graph, side1, blocked) || !usable(graph, side2, blocked)) continue;
      relax(node, viaA, knightCost, -1);
    }
    for (const index of dropStart.get(node) ?? []) {
      const drop = drops[index]!;
      relax(node, reverse ? drop.from : drop.to, options.costs.dropCost!(drop.height), -2 - index);
    }
    for (const index of extraStart.get(node) ?? []) {
      const link = links[index]!;
      relax(node, reverse ? link.from : link.to, link.cost, index);
    }
  }
  return { cost, parent, via, source, settled };
}

export interface PathStep {
  node: number;
  /** How this node was entered (see SearchResult.via). */
  via: number;
}

/** Nodes from a source to `node` (forward search) or from `node` to a source (reverse search). */
export function tracePath(result: SearchResult, node: number, direction: "forward" | "reverse" = "forward"): PathStep[] {
  if (!Number.isFinite(result.cost[node]!)) return [];
  const steps: PathStep[] = [];
  for (let current = node; current !== -1; current = result.parent[current]!) steps.push({ node: current, via: result.via[current]! });
  if (direction === "forward") return steps.reverse();
  // Reverse search: parents point towards the source; edges are followed backwards, so the "via" of a node
  // describes the edge between it and its parent.
  return steps.map((step, index) => ({ node: step.node, via: index === 0 ? -1 : steps[index - 1]!.via }));
}

export interface PathPoint {
  x: number;
  y: number;
  z: number;
  node: number;
  /** Edge used to reach this point: "walk", "drop", or the link kind. */
  edge: string;
  linkId?: string;
}

export interface PathSummary {
  points: PathPoint[];
  /** Horizontal length (cm). */
  horizontal: number;
  /** 3D length (cm). */
  length3d: number;
  /** Seconds along the smoothed path (walking at the profile speed + edge costs). */
  time: number;
  /** Seconds as computed by the graph search (before smoothing). */
  searchTime: number;
  edges: { kind: string; id?: string; cost: number }[];
}

/**
 * Straight walk from node a to node b over the grid: every crossed column must be entered through a
 * connection of the current node and be usable (same floor continuity as the graph).
 */
export function canWalkStraight(graph: NavGraph, a: number, b: number, blocked: Uint8Array | null | undefined): boolean {
  const { width, cellSize, originX, originY } = graph.spec;
  const x0 = nodeX(graph, a), y0 = nodeY(graph, a);
  const x1 = nodeX(graph, b), y1 = nodeY(graph, b);
  let cx = graph.column[a]! % width;
  let cy = Math.floor(graph.column[a]! / width);
  const ex = graph.column[b]! % width;
  const ey = Math.floor(graph.column[b]! / width);
  const dx = x1 - x0, dy = y1 - y0;
  const stepX = Math.sign(dx), stepY = Math.sign(dy);
  // Amanatides–Woo traversal of the cells crossed by the segment.
  let tMaxX = dx !== 0 ? (((cx + (stepX > 0 ? 1 : 0)) * cellSize + originX) - x0) / dx : Infinity;
  let tMaxY = dy !== 0 ? (((cy + (stepY > 0 ? 1 : 0)) * cellSize + originY) - y0) / dy : Infinity;
  const tDeltaX = dx !== 0 ? cellSize / Math.abs(dx) : Infinity;
  const tDeltaY = dy !== 0 ? cellSize / Math.abs(dy) : Infinity;
  let node = a;
  let guard = 0;
  while ((cx !== ex || cy !== ey) && guard++ < 100000) {
    let direction: number;
    if (Math.abs(tMaxX - tMaxY) < 1e-9) {
      // Exactly through a corner: diagonal move (needs both sides).
      direction = DIRECTIONS.findIndex(([ddx, ddy]) => ddx === stepX && ddy === stepY);
      const sideA = graph.neighbor[node * 8 + ((direction + 7) % 8)]!;
      const sideB = graph.neighbor[node * 8 + ((direction + 1) % 8)]!;
      if (!usable(graph, sideA, blocked) || !usable(graph, sideB, blocked)) return false;
      cx += stepX; cy += stepY; tMaxX += tDeltaX; tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      direction = stepX > 0 ? 0 : 4;
      cx += stepX; tMaxX += tDeltaX;
    } else {
      direction = stepY > 0 ? 2 : 6;
      cy += stepY; tMaxY += tDeltaY;
    }
    const next = graph.neighbor[node * 8 + direction]!;
    if (!usable(graph, next, blocked)) return false;
    node = next;
  }
  return node === b;
}

/** Shortens a traced path (any-angle) between interaction edges and returns lengths and times. */
export function summarisePath(graph: NavGraph, steps: readonly PathStep[], options: SearchOptions, searchTime: number): PathSummary {
  const links = options.links ?? [];
  const drops = graph.drops;
  const points: PathPoint[] = [];
  const edges: PathSummary["edges"] = [];
  const point = (node: number, edge: string, linkId?: string): PathPoint => ({ x: nodeX(graph, node), y: nodeY(graph, node), z: nodeZ(graph, node), node, edge, ...(linkId ? { linkId } : {}) });
  // Split into walking segments separated by drops / links.
  let segment: number[] = [];
  const flush = () => {
    if (!segment.length) return;
    let anchor = 0;
    if (!points.length || points[points.length - 1]!.node !== segment[0]) points.push(point(segment[0]!, "walk"));
    // Greedy string pulling: extend the straight walk until it fails (linear in the path length).
    while (anchor < segment.length - 1) {
      let far = anchor + 1;
      for (let candidate = anchor + 2; candidate < segment.length && candidate - anchor <= 400; candidate += 1) {
        if (canWalkStraight(graph, segment[anchor]!, segment[candidate]!, options.blocked)) far = candidate;
        else break;
      }
      points.push(point(segment[far]!, "walk"));
      anchor = far;
    }
    segment = [];
  };
  steps.forEach((step, index) => {
    if (index === 0 || step.via === -1) { segment.push(step.node); return; }
    flush();
    if (step.via >= 0) {
      const link = links[step.via]!;
      points.push(point(step.node, link.kind, link.id));
      edges.push({ kind: link.kind, id: link.id, cost: link.cost });
    } else {
      const drop = drops[-2 - step.via]!;
      points.push(point(step.node, "drop"));
      edges.push({ kind: "drop", cost: options.costs.dropCost ? options.costs.dropCost(drop.height) : 0 });
    }
    segment.push(step.node);
  });
  flush();
  let horizontal = 0;
  let length3d = 0;
  let walkTime = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const flat = Math.hypot(b.x - a.x, b.y - a.y);
    horizontal += flat;
    length3d += Math.hypot(flat, b.z - a.z);
    if (b.edge === "walk") walkTime += flat / options.costs.speed;
  }
  const time = walkTime + edges.reduce((sum, edge) => sum + edge.cost, 0);
  return { points, horizontal, length3d, time, searchTime, edges };
}

/** Point-to-point fastest path (A*). Null when unreachable. */
export function findPath(graph: NavGraph, from: number, to: number, options: SearchOptions): PathSummary | null {
  const result = search(graph, [{ node: from }], { ...options, direction: "forward", target: to });
  if (!Number.isFinite(result.cost[to]!)) return null;
  return summarisePath(graph, tracePath(result, to), options, result.cost[to]!);
}
