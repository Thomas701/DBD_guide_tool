/**
 * Navigation graph of one role (survivor, killer…) built from its open spans.
 *
 * - Two nodes of adjacent columns are connected when the floor difference is at most the step height and the
 *   shared free height fits the capsule.
 * - A drop is a one-way connection to a lower node of the adjacent column (falling off a ledge).
 * - Walls: directions with neither a connection nor a drop. Clearance = horizontal distance from the node centre to
 *   the nearest wall edge (vector propagation of the nearest obstacle point), so a node is usable by a capsule of
 *   radius r when clearance ≥ r (Recast's erosion, with Euclidean distances).
 */
import { OPEN_SKY, type GridSpec, type OpenSpans } from "./heightfield.js";

/** 8 directions: E, NE, N, NW, W, SW, S, SE (x right, y up in grid space). */
export const DIRECTIONS: readonly (readonly [number, number])[] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

export interface AgentShape {
  /** Capsule radius (cm). */
  radius: number;
  /** Full capsule height (cm). */
  height: number;
  /** Maximum step up/down without falling (cm). */
  stepHeight: number;
}

export interface Drop {
  from: number;
  to: number;
  height: number;
}

export interface NavGraph {
  spec: GridSpec;
  spans: OpenSpans;
  agent: AgentShape;
  nodeCount: number;
  /** Column (row * width + x) of each node. */
  column: Int32Array;
  /** neighbor[node * 8 + direction] = connected node or −1 (ignores clearance). */
  neighbor: Int32Array;
  /** Distance (cm) from the node centre to the nearest wall edge. */
  clearance: Float32Array;
  /** 1 when the capsule fits (clearance ≥ radius). */
  walkable: Uint8Array;
  drops: Drop[];
  /** Connected component id of walkable nodes (−1 for non-walkable), ignoring drops and links. */
  component: Int32Array;
  /**
   * 1 for nodes of the play area (set by the analysis session: reachable from the main area with the exit gates
   * closed); points outside (beyond the gates, outside the perimeter) are avoided when snapping.
   */
  playable?: Uint8Array;
}

export function nodeX(graph: NavGraph, node: number): number {
  return graph.spec.originX + ((graph.column[node]! % graph.spec.width) + 0.5) * graph.spec.cellSize;
}

export function nodeY(graph: NavGraph, node: number): number {
  return graph.spec.originY + (Math.floor(graph.column[node]! / graph.spec.width) + 0.5) * graph.spec.cellSize;
}

export function nodeZ(graph: NavGraph, node: number): number {
  return graph.spans.floor[node]!;
}

function bestNeighbour(spans: OpenSpans, column: number, floor: number, ceiling: number, agent: AgentShape): number {
  let best = -1;
  let bestDifference = Infinity;
  for (let other = spans.columnStart[column]!; other < spans.columnStart[column + 1]!; other += 1) {
    const difference = Math.abs(spans.floor[other]! - floor);
    if (difference > agent.stepHeight) continue;
    const shared = Math.min(ceiling, spans.ceiling[other]!) - Math.max(floor, spans.floor[other]!);
    if (shared < agent.height) continue;
    if (difference < bestDifference) { best = other; bestDifference = difference; }
  }
  return best;
}

function dropTarget(spans: OpenSpans, column: number, floor: number, agent: AgentShape): number {
  let best = -1;
  for (let other = spans.columnStart[column]!; other < spans.columnStart[column + 1]!; other += 1) {
    if (spans.floor[other]! >= floor - agent.stepHeight) continue;
    if (spans.ceiling[other]! < floor + agent.height) continue;
    if (best === -1 || spans.floor[other]! > spans.floor[best]!) best = other;
  }
  return best;
}

export function buildNavGraph(spans: OpenSpans, agent: AgentShape): NavGraph {
  const { width, height, cellSize } = spans.spec;
  const nodeCount = spans.floor.length;
  const column = new Int32Array(nodeCount);
  for (let c = 0; c < width * height; c += 1) for (let node = spans.columnStart[c]!; node < spans.columnStart[c + 1]!; node += 1) column[node] = c;

  const neighbor = new Int32Array(nodeCount * 8).fill(-1);
  const wall = new Uint8Array(nodeCount);
  const candidates: { from: number; to: number; direction: number }[] = [];
  for (let node = 0; node < nodeCount; node += 1) {
    const x = column[node]! % width;
    const y = Math.floor(column[node]! / width);
    const floor = spans.floor[node]!;
    const ceiling = spans.ceiling[node]!;
    for (let direction = 0; direction < 8; direction += 1) {
      const [dx, dy] = DIRECTIONS[direction]!;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) { wall[node] = wall[node]! | (1 << direction); continue; }
      const target = bestNeighbour(spans, ny * width + nx, floor, ceiling, agent);
      if (target !== -1) { neighbor[node * 8 + direction] = target; continue; }
      const drop = dropTarget(spans, ny * width + nx, floor, agent);
      if (drop !== -1) {
        if (direction % 2 === 0) candidates.push({ from: node, to: drop, direction });
        continue;
      }
      wall[node] = wall[node]! | (1 << direction);
    }
  }
  // Diagonal moves need both orthogonal paths (no corner cutting).
  for (let node = 0; node < nodeCount; node += 1) {
    for (let direction = 1; direction < 8; direction += 2) {
      const target = neighbor[node * 8 + direction]!;
      if (target === -1) continue;
      const a = neighbor[node * 8 + direction - 1]!;
      const b = neighbor[node * 8 + ((direction + 1) % 8)]!;
      const viaA = a !== -1 && neighbor[a * 8 + ((direction + 1) % 8)] === target;
      const viaB = b !== -1 && neighbor[b * 8 + direction - 1] === target;
      if (!viaA || !viaB) neighbor[node * 8 + direction] = -1;
    }
  }

  const clearance = computeClearance(spans, column, neighbor, wall);
  const walkable = new Uint8Array(nodeCount);
  for (let node = 0; node < nodeCount; node += 1) walkable[node] = clearance[node]! + 1e-3 >= agent.radius ? 1 : 0;

  // Landing: the capsule slides down the face and lands at least one radius away from it, so the drop leads to the
  // first usable node of the lower floor in the direction of the jump (a few cells further at most).
  const drops: Drop[] = [];
  const seen = new Set<number>();
  const maxSteps = Math.ceil(agent.radius / cellSize) + 2;
  for (const candidate of candidates) {
    let landing = candidate.to;
    for (let step = 0; step < maxSteps && landing !== -1 && !walkable[landing]; step += 1) landing = neighbor[landing * 8 + candidate.direction]!;
    if (landing === -1 || !walkable[landing]) continue;
    const key = candidate.from * 8 + candidate.direction;
    if (seen.has(key)) continue;
    seen.add(key);
    drops.push({ from: candidate.from, to: landing, height: spans.floor[candidate.from]! - spans.floor[landing]! });
  }
  const graph: NavGraph = { spec: spans.spec, spans, agent, nodeCount, column, neighbor, clearance, walkable, drops, component: new Int32Array(nodeCount).fill(-1) };
  labelComponents(graph);
  return graph;
}

/**
 * Nearest wall edge by vector propagation: every node adjacent to a wall seeds the obstacle point(s) on its cell
 * boundary; a Dijkstra-like sweep propagates, for each node, the nearest obstacle point known by its neighbours.
 */
function computeClearance(spans: OpenSpans, column: Int32Array, neighbor: Int32Array, wall: Uint8Array): Float32Array {
  const { width, cellSize } = spans.spec;
  const count = column.length;
  // Float64 working copy: Float32 rounding would let equal distances "improve" forever.
  const distance = new Float64Array(count).fill(Infinity);
  const obstacleX = new Float32Array(count);
  const obstacleY = new Float32Array(count);
  const centreX = (node: number) => ((column[node]! % width) + 0.5) * cellSize;
  const centreY = (node: number) => (Math.floor(column[node]! / width) + 0.5) * cellSize;
  const heap = new MinHeap(count);
  const half = cellSize / 2;
  for (let node = 0; node < count; node += 1) {
    const walls = wall[node]!;
    if (!walls) continue;
    const cx = centreX(node);
    const cy = centreY(node);
    for (let direction = 0; direction < 8; direction += 1) {
      if (!(walls & (1 << direction))) continue;
      const [dx, dy] = DIRECTIONS[direction]!;
      // Orthogonal wall: the shared edge (closest point = edge midpoint); diagonal: the shared corner.
      const ox = cx + dx * half;
      const oy = cy + dy * half;
      const d = Math.hypot(ox - cx, oy - cy);
      if (d < distance[node]!) { distance[node] = d; obstacleX[node] = ox; obstacleY[node] = oy; }
    }
    heap.push(node, distance[node]!);
  }
  while (heap.size) {
    const node = heap.pop();
    const ox = obstacleX[node]!;
    const oy = obstacleY[node]!;
    for (let direction = 0; direction < 8; direction += 1) {
      const next = neighbor[node * 8 + direction]!;
      if (next === -1) continue;
      const d = Math.hypot(centreX(next) - ox, centreY(next) - oy);
      if (d + 1e-6 < distance[next]!) {
        distance[next] = d;
        obstacleX[next] = ox;
        obstacleY[next] = oy;
        heap.push(next, d);
      }
    }
  }
  for (let node = 0; node < count; node += 1) if (!Number.isFinite(distance[node]!)) distance[node] = OPEN_SKY;
  return Float32Array.from(distance);
}

function labelComponents(graph: NavGraph): void {
  let label = 0;
  const stack: number[] = [];
  for (let start = 0; start < graph.nodeCount; start += 1) {
    if (!graph.walkable[start] || graph.component[start] !== -1) continue;
    graph.component[start] = label;
    stack.push(start);
    while (stack.length) {
      const node = stack.pop()!;
      for (let direction = 0; direction < 8; direction += 2) {
        const next = graph.neighbor[node * 8 + direction]!;
        if (next === -1 || !graph.walkable[next] || graph.component[next] !== -1) continue;
        graph.component[next] = label;
        stack.push(next);
      }
    }
    label += 1;
  }
}

/** Binary min-heap of node ids keyed by a float priority (duplicates allowed; stale entries skipped by callers). */
export class MinHeap {
  private nodes: Int32Array;
  private keys: Float64Array;
  size = 0;

  constructor(capacity = 1024) {
    this.nodes = new Int32Array(Math.max(16, capacity));
    this.keys = new Float64Array(Math.max(16, capacity));
  }

  push(node: number, key: number): void {
    if (this.size === this.nodes.length) {
      const nodes = new Int32Array(this.nodes.length * 2);
      nodes.set(this.nodes);
      this.nodes = nodes;
      const keys = new Float64Array(this.keys.length * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    let index = this.size++;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.nodes[index] = this.nodes[parent]!;
      this.keys[index] = this.keys[parent]!;
      index = parent;
    }
    this.nodes[index] = node;
    this.keys[index] = key;
  }

  peekKey(): number {
    return this.keys[0]!;
  }

  pop(): number {
    const top = this.nodes[0]!;
    const lastNode = this.nodes[--this.size]!;
    const lastKey = this.keys[this.size]!;
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && this.keys[child + 1]! < this.keys[child]!) child += 1;
      if (this.keys[child]! >= lastKey) break;
      this.nodes[index] = this.nodes[child]!;
      this.keys[index] = this.keys[child]!;
      index = child;
    }
    if (this.size > 0) {
      this.nodes[index] = lastNode;
      this.keys[index] = lastKey;
    }
    return top;
  }
}

/** Node of the column containing (x, y) whose floor is closest below z + stepHeight (or the closest overall). */
export function nodeAt(graph: NavGraph, x: number, y: number, z: number | null, options: { walkableOnly?: boolean } = {}): number {
  const { originX, originY, cellSize, width, height } = graph.spec;
  const cx = Math.floor((x - originX) / cellSize);
  const cy = Math.floor((y - originY) / cellSize);
  if (cx < 0 || cy < 0 || cx >= width || cy >= height) return -1;
  const c = cy * width + cx;
  let best = -1;
  let bestScore = Infinity;
  for (let node = graph.spans.columnStart[c]!; node < graph.spans.columnStart[c + 1]!; node += 1) {
    if (options.walkableOnly && !graph.walkable[node]) continue;
    const floor = graph.spans.floor[node]!;
    const score = z === null ? -floor : (floor <= z + graph.agent.stepHeight ? z - floor : (floor - z) * 4);
    if (score < bestScore) { bestScore = score; best = node; }
  }
  return best;
}

/** Connected component with the most walkable nodes (the main play area), cached per graph. */
const MAIN_COMPONENT = new WeakMap<NavGraph, number>();
export function mainComponent(graph: NavGraph): number {
  let main = MAIN_COMPONENT.get(graph);
  if (main === undefined) {
    const sizes = new Map<number, number>();
    for (let node = 0; node < graph.nodeCount; node += 1) if (graph.component[node]! >= 0) sizes.set(graph.component[node]!, (sizes.get(graph.component[node]!) ?? 0) + 1);
    main = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
    MAIN_COMPONENT.set(graph, main);
  }
  return main;
}

/**
 * Nearest walkable node to a 3D point, searching rings of columns up to `maxDistance` (cm). Nodes outside the main
 * play area (isolated tops of structures, closed pockets) are only chosen when nothing else is close.
 */
export function nearestWalkable(graph: NavGraph, x: number, y: number, z: number, maxDistance = 300): number {
  const main = mainComponent(graph);
  const { originX, originY, cellSize, width, height } = graph.spec;
  const cx = Math.floor((x - originX) / cellSize);
  const cy = Math.floor((y - originY) / cellSize);
  const rings = Math.ceil(maxDistance / cellSize);
  let best = -1;
  let bestScore = Infinity;
  for (let ring = 0; ring <= rings; ring += 1) {
    if (best !== -1 && (ring - 1) * cellSize > Math.sqrt(bestScore)) break;
    for (let dy = -ring; dy <= ring; dy += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const px = cx + dx;
        const py = cy + dy;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const c = py * width + px;
        for (let node = graph.spans.columnStart[c]!; node < graph.spans.columnStart[c + 1]!; node += 1) {
          if (!graph.walkable[node]) continue;
          const horizontal = Math.hypot((px + 0.5) * cellSize + originX - x, (py + 0.5) * cellSize + originY - y);
          const vertical = graph.spans.floor[node]! - z;
          // Floors far above the point (another storey) are heavily penalised.
          const isolated = graph.playable ? (graph.playable[node] ? 0 : 400 * 400) : graph.component[node] !== main ? 250 * 250 : 0;
          const score = horizontal * horizontal + (vertical > graph.agent.stepHeight ? vertical * vertical * 16 : vertical * vertical) + isolated;
          if (score < bestScore) { bestScore = score; best = node; }
        }
      }
    }
  }
  return best;
}
