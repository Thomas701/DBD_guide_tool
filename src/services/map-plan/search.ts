/**
 * Frequency analysis of the 2D plan: heat maps of the potential locations (how often an object of a category stands
 * in a zone over the pre-generated seeds), the advised hatch search route, and a walking path on a seed's layout.
 * Pure functions (no DOM), plan frame in centimetres.
 */
import type { PlanFile, PlanPotential } from "./plan.js";

type Bounds = PlanFile["bounds"];

export interface HeatGrid {
  /** Cells per row and per column; cell (i, j) covers x ∈ minX + [i, i+1)·cell, y ∈ maxY − [j, j+1)·cell. */
  width: number;
  height: number;
  /** Cell size (cm). */
  cell: number;
  /** Expected number of objects per cell neighbourhood (sum of the locations' frequencies, Gaussian kernel). */
  values: Float32Array;
  max: number;
}

/** Frequency density of a category: each potential location spreads its occupancy with a Gaussian of `sigma` cm. */
export function heatGrid(bounds: Bounds, points: readonly PlanPotential[], cell = 100, sigma = 350): HeatGrid {
  const width = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell));
  const height = Math.max(1, Math.ceil((bounds.maxY - bounds.minY) / cell));
  const values = new Float32Array(width * height);
  const reach = Math.ceil((sigma * 3) / cell);
  const scale = 1 / (2 * sigma * sigma);
  for (const point of points) {
    if (!(point.f > 0)) continue;
    const ci = Math.floor((point.p[0] - bounds.minX) / cell);
    const cj = Math.floor((bounds.maxY - point.p[1]) / cell);
    for (let j = Math.max(0, cj - reach); j <= Math.min(height - 1, cj + reach); j += 1) {
      const dy = bounds.maxY - (j + 0.5) * cell - point.p[1];
      for (let i = Math.max(0, ci - reach); i <= Math.min(width - 1, ci + reach); i += 1) {
        const dx = bounds.minX + (i + 0.5) * cell - point.p[0];
        values[j * width + i] = values[j * width + i]! + point.f * Math.exp(-(dx * dx + dy * dy) * scale);
      }
    }
  }
  let max = 0;
  for (const value of values) if (value > max) max = value;
  return { width, height, cell, values, max };
}

/** Colour ramp of the heat map (relative value 0–1): transparent → yellow → orange → red. */
export const HEAT_STOPS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 255, 236, 120, 0],
  [0.12, 255, 226, 90, 70],
  [0.45, 255, 150, 40, 150],
  [1, 230, 30, 30, 215],
];

type Stops = ReadonlyArray<readonly [number, number, number, number, number]>;

/** Colour ramp of the "far from the hooks" map: transparent → green → bright mint. */
export const SAFE_STOPS: Stops = [
  [0, 40, 200, 140, 0],
  [0.3, 60, 220, 150, 60],
  [0.7, 40, 215, 140, 150],
  [1, 150, 255, 205, 220],
];

export function heatColor(t: number, stops: Stops = HEAT_STOPS): [number, number, number, number] {
  const value = Math.max(0, Math.min(1, t));
  for (let index = 1; index < stops.length; index += 1) {
    const [t1, ...b] = stops[index]!;
    const [t0, ...a] = stops[index - 1]!;
    if (value <= t1) {
      const k = (value - t0) / (t1 - t0);
      return [0, 1, 2, 3].map((channel) => a[channel]! + (b[channel]! - a[channel]!) * k) as [number, number, number, number];
    }
  }
  const last = stops[stops.length - 1]!;
  return [last[1], last[2], last[3], last[4]];
}

/**
 * RGBA pixels of a heat grid (one pixel per cell). Values are relative to the map's maximum, with a gamma so the
 * secondary zones stay visible next to a location that is (almost) always used.
 */
export function heatPixels(grid: HeatGrid, gamma = 0.7, stops: Stops = HEAT_STOPS, floor = 0.04): Uint8ClampedArray {
  const out = new Uint8ClampedArray(grid.width * grid.height * 4);
  if (!grid.max) return out;
  for (let index = 0; index < grid.values.length; index += 1) {
    const t = Math.pow(grid.values[index]! / grid.max, gamma);
    if (t < floor) continue;
    const [r, g, b, a] = heatColor(t, stops);
    out[index * 4] = r; out[index * 4 + 1] = g; out[index * 4 + 2] = b; out[index * 4 + 3] = a;
  }
  return out;
}

/** Cells (grid of `cell` cm over `bounds`) within `radius` cm of a point: the area where the players can be. */
export function areaMask(bounds: Bounds, points: ReadonlyArray<readonly [number, number]>, cell: number, radius: number): { width: number; height: number; mask: Uint8Array } {
  const width = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell));
  const height = Math.max(1, Math.ceil((bounds.maxY - bounds.minY) / cell));
  const mask = new Uint8Array(width * height);
  const reach = Math.ceil(radius / cell);
  for (const [x, y] of points) {
    const ci = Math.floor((x - bounds.minX) / cell), cj = Math.floor((bounds.maxY - y) / cell);
    for (let j = Math.max(0, cj - reach); j <= Math.min(height - 1, cj + reach); j += 1) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(width - 1, ci + reach); i += 1) {
        if (Math.hypot(bounds.minX + (i + 0.5) * cell - x, bounds.maxY - (j + 0.5) * cell - y) <= radius) mask[j * width + i] = 1;
      }
    }
  }
  return { width, height, mask };
}

/** Running sum of the distance (cm) from each masked cell to the nearest point of each layout added. */
export interface NearestDistances { width: number; height: number; cell: number; mask: Uint8Array; sum: Float64Array; layouts: number }

export function nearestDistances(bounds: Bounds, cell: number, area: { width: number; height: number; mask: Uint8Array }): NearestDistances {
  return { width: area.width, height: area.height, cell, mask: area.mask, sum: new Float64Array(area.width * area.height), layouts: 0 };
}

/** Adds one layout (e.g. the hooks of a seed): straight-line distance from each cell to its nearest point. */
export function addLayout(target: NearestDistances, bounds: Bounds, points: ReadonlyArray<readonly [number, number]>): void {
  if (!points.length) return;
  for (let j = 0; j < target.height; j += 1) {
    const y = bounds.maxY - (j + 0.5) * target.cell;
    for (let i = 0; i < target.width; i += 1) {
      const index = j * target.width + i;
      if (!target.mask[index]) continue;
      const x = bounds.minX + (i + 0.5) * target.cell;
      let best = Infinity;
      for (const point of points) {
        const dx = point[0] - x, dy = point[1] - y;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      target.sum[index] = target.sum[index]! + Math.sqrt(best);
    }
  }
  target.layouts += 1;
}

/** Mean distance to the nearest point (metres) as a heat grid (0 outside the mask). */
export function meanDistanceGrid(target: NearestDistances): HeatGrid {
  const values = new Float32Array(target.width * target.height);
  let max = 0;
  if (target.layouts) {
    for (let index = 0; index < values.length; index += 1) {
      values[index] = target.sum[index]! / target.layouts / 100;
      if (values[index]! > max) max = values[index]!;
    }
  }
  return { width: target.width, height: target.height, cell: target.cell, values, max };
}

export interface RouteStop {
  /** Plan-frame position (cm): one of the hatch's potential locations. */
  p: readonly [number, number, number];
  /** Share of the hatch's positions (weighted by frequency) newly within reach at this stop (0–1). */
  gain: number;
  /** Share within reach after this stop (0–1). */
  cumulative: number;
}

/**
 * Advised search route for an object present once per match (the hatch): stops on its potential locations, each
 * one bringing new locations within `radius` cm (where the object is seen or heard). The first stop covers the most
 * likely zone; each next stop maximises the newly covered probability per distance walked (plus one radius, so tiny
 * hops are not favoured), until `target` of the probability is covered; the order is then improved to shorten the
 * expected distance walked before the object is within reach. The order holds for every seed: the player does not
 * know the seed of the match.
 */
export function searchRoute(points: readonly PlanPotential[], radius: number, target = 0.95, maxStops = 24): RouteStop[] {
  const candidates = points.filter((point) => point.f > 0);
  const total = candidates.reduce((sum, point) => sum + point.f, 0);
  if (!total) return [];
  const weight = candidates.map((point) => point.f / total);
  const covered = new Uint8Array(candidates.length);
  const near = candidates.map((a) => candidates.map((b, index) => (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) <= radius ? index : -1)).filter((index) => index >= 0));
  const gainOf = (index: number) => near[index]!.reduce((sum, other) => sum + (covered[other] ? 0 : weight[other]!), 0);
  const stops: RouteStop[] = [];
  let cumulative = 0;
  let current: PlanPotential | null = null;
  const chosen: number[] = [];
  while (cumulative < target && stops.length < maxStops) {
    let best = -1, bestScore = 0, bestGain = 0;
    for (let index = 0; index < candidates.length; index += 1) {
      const gain = gainOf(index);
      if (gain <= 1e-9) continue;
      const score = current ? gain / (Math.hypot(candidates[index]!.p[0] - current.p[0], candidates[index]!.p[1] - current.p[1]) + radius) : gain;
      if (score > bestScore) { bestScore = score; best = index; bestGain = gain; }
    }
    if (best < 0) break;
    for (const other of near[best]!) covered[other] = 1;
    cumulative = Math.min(1, cumulative + bestGain);
    current = candidates[best]!;
    stops.push({ p: current.p, gain: bestGain, cumulative });
    chosen.push(best);
  }
  return improveOrder(chosen, candidates, near, weight);
}

/**
 * Reorders the chosen stops (2-opt: segment reversals) to minimise the expected distance walked before the object
 * is within reach: Σ gain(stop) × distance from the first stop, gains taken in the visiting order.
 */
function improveOrder(order: number[], candidates: readonly PlanPotential[], near: readonly number[][], weight: readonly number[]): RouteStop[] {
  const evaluate = (sequence: readonly number[]) => {
    const covered = new Uint8Array(candidates.length);
    let distance = 0, cost = 0, cumulative = 0;
    const stops: RouteStop[] = [];
    sequence.forEach((index, position) => {
      if (position) distance += Math.hypot(candidates[index]!.p[0] - candidates[sequence[position - 1]!]!.p[0], candidates[index]!.p[1] - candidates[sequence[position - 1]!]!.p[1]);
      let gain = 0;
      for (const other of near[index]!) if (!covered[other]) { covered[other] = 1; gain += weight[other]!; }
      cost += gain * distance;
      cumulative = Math.min(1, cumulative + gain);
      stops.push({ p: candidates[index]!.p, gain, cumulative });
    });
    return { cost, stops };
  };
  let best = [...order];
  let bestCost = evaluate(best).cost;
  for (let improved = true, rounds = 0; improved && rounds < 50; rounds += 1) {
    improved = false;
    for (let i = 0; i < best.length - 1; i += 1) {
      for (let j = i + 1; j < best.length; j += 1) {
        const candidate = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
        const cost = evaluate(candidate).cost;
        if (cost < bestCost - 1e-6) { best = candidate; bestCost = cost; improved = true; }
      }
    }
  }
  // A stop that no longer brings anything in the new order is dropped.
  return evaluate(best).stops.filter((stop) => stop.gain > 1e-9);
}

export interface WalkGrid {
  /** Cells per row and per column (each `cell` image pixels). */
  width: number;
  height: number;
  cell: number;
  /** 1: blocked (wall or obstacle of 90 cm or more, or outside the playable area). */
  blocked: Uint8Array;
}

/**
 * Walkable cells of a composed seed (data channels of scripts/maps/build-plan.mjs: G = obstacle height / 2 cm).
 * A cell is blocked when at least 40 % of its pixels hold an obstacle a survivor cannot walk over (≥ 90 cm), or
 * when it lies outside `area` (pixel rectangle of the playable grid). With `requireFloor`, pixels without any
 * collision data (the void around the map) count as blocked too.
 */
export function walkGrid(data: ArrayLike<number>, width: number, height: number, area: readonly [number, number, number, number], cell = 4, requireFloor = false): WalkGrid {
  const columns = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const blocked = new Uint8Array(columns * rows);
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < columns; i += 1) {
      let wall = 0, count = 0;
      for (let y = j * cell; y < Math.min(height, (j + 1) * cell); y += 1) {
        for (let x = i * cell; x < Math.min(width, (i + 1) * cell); x += 1) {
          count += 1;
          if (x < area[0] || y < area[1] || x >= area[2] || y >= area[3]) { wall += 1; continue; }
          const p = (y * width + x) * 4;
          if (data[p + 3] ? data[p + 1]! * 2 >= 90 : requireFloor) wall += 1;
        }
      }
      if (wall >= count * 0.4) blocked[j * columns + i] = 1;
    }
  }
  return { width: columns, height: rows, cell, blocked };
}

/**
 * Shortest walking path between two plan points on a walk grid (A*, 8 neighbours, no corner cutting), smoothed by
 * line of sight. Returns plan points (cm), or null when the grid has no path (the caller draws a straight line).
 */
export function findPath(grid: WalkGrid, bounds: Bounds, resolution: number, from: readonly [number, number], to: readonly [number, number]): Array<[number, number]> | null {
  const size = grid.cell * resolution;
  const toCell = (point: readonly [number, number]): [number, number] => [Math.floor((point[0] - bounds.minX) / size), Math.floor((bounds.maxY - point[1]) / size)];
  const toPlan = (i: number, j: number): [number, number] => [bounds.minX + (i + 0.5) * size, bounds.maxY - (j + 0.5) * size];
  const free = (i: number, j: number) => i >= 0 && j >= 0 && i < grid.width && j < grid.height && !grid.blocked[j * grid.width + i];
  const snap = ([i, j]: [number, number]): [number, number] | null => {
    if (free(i, j)) return [i, j];
    for (let r = 1; r <= 8; r += 1) {
      for (let dj = -r; dj <= r; dj += 1) for (let di = -r; di <= r; di += 1) {
        if (Math.max(Math.abs(di), Math.abs(dj)) === r && free(i + di, j + dj)) return [i + di, j + dj];
      }
    }
    return null;
  };
  const start = snap(toCell(from)), goal = snap(toCell(to));
  if (!start || !goal) return null;
  const w = grid.width;
  const startIndex = start[1] * w + start[0], goalIndex = goal[1] * w + goal[0];
  const g = new Float32Array(grid.width * grid.height).fill(Infinity);
  const parent = new Int32Array(grid.width * grid.height).fill(-1);
  const closed = new Uint8Array(grid.width * grid.height);
  const heuristic = (index: number) => {
    const dx = Math.abs((index % w) - goal[0]), dy = Math.abs(Math.floor(index / w) - goal[1]);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  // Binary heap of [f, index].
  const heap: Array<[number, number]> = [];
  const push = (item: [number, number]) => {
    heap.push(item);
    let k = heap.length - 1;
    while (k > 0) { const up = (k - 1) >> 1; if (heap[up]![0] <= item[0]) break; heap[k] = heap[up]!; k = up; }
    heap[k] = item;
  };
  const pop = (): [number, number] => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      let k = 0;
      for (;;) {
        const left = k * 2 + 1, right = left + 1;
        let smallest = k;
        const value = (index: number) => (index === k ? last[0] : heap[index]![0]);
        if (left < heap.length && heap[left]![0] < value(smallest)) smallest = left;
        if (right < heap.length && heap[right]![0] < value(smallest)) smallest = right;
        if (smallest === k) break;
        heap[k] = heap[smallest]!; k = smallest;
      }
      heap[k] = last;
    }
    return top;
  };
  g[startIndex] = 0;
  push([heuristic(startIndex), startIndex]);
  let found = false;
  while (heap.length) {
    const [, index] = pop();
    if (closed[index]) continue;
    if (index === goalIndex) { found = true; break; }
    closed[index] = 1;
    const i = index % w, j = Math.floor(index / w);
    for (let dj = -1; dj <= 1; dj += 1) for (let di = -1; di <= 1; di += 1) {
      if (!di && !dj) continue;
      const ni = i + di, nj = j + dj;
      if (!free(ni, nj)) continue;
      if (di && dj && (!free(i + di, j) || !free(i, j + dj))) continue;
      const next = nj * w + ni;
      const cost = g[index]! + (di && dj ? Math.SQRT2 : 1);
      if (cost < g[next]!) { g[next] = cost; parent[next] = index; push([cost + heuristic(next), next]); }
    }
  }
  if (!found) return null;
  const cells: Array<[number, number]> = [];
  for (let index = goalIndex; index >= 0; index = parent[index]!) cells.push([index % w, Math.floor(index / w)]);
  cells.reverse();
  // Line of sight between cells (samples every half cell).
  const visible = (a: [number, number], b: [number, number]) => {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2);
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps;
      const x = a[0] + 0.5 + (b[0] - a[0]) * t, y = a[1] + 0.5 + (b[1] - a[1]) * t;
      if (!free(Math.floor(x), Math.floor(y))) return false;
    }
    return true;
  };
  const smooth: Array<[number, number]> = [cells[0]!];
  let anchor = 0;
  for (let index = 2; index < cells.length; index += 1) {
    if (!visible(cells[anchor]!, cells[index]!)) { anchor = index - 1; smooth.push(cells[anchor]!); }
  }
  if (cells.length > 1) smooth.push(cells[cells.length - 1]!);
  const path = smooth.map(([i, j]) => toPlan(i, j));
  path[0] = [from[0], from[1]];
  path[path.length - 1] = [to[0], to[1]];
  return path;
}

/** Walk cells reachable from any of `starts` (plan points, cm): the playable area of the seed (4 neighbours). */
export function reachableCells(grid: WalkGrid, bounds: Bounds, resolution: number, starts: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const size = grid.cell * resolution;
  const seen = new Uint8Array(grid.width * grid.height);
  const queue: number[] = [];
  for (const [x, y] of starts) {
    const i = Math.floor((x - bounds.minX) / size), j = Math.floor((bounds.maxY - y) / size);
    if (i < 0 || j < 0 || i >= grid.width || j >= grid.height) continue;
    const index = j * grid.width + i;
    if (grid.blocked[index] || seen[index]) continue;
    seen[index] = 1;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head]!;
    const i = index % grid.width, j = Math.floor(index / grid.width);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= grid.width || nj >= grid.height) continue;
      const next = nj * grid.width + ni;
      if (grid.blocked[next] || seen[next]) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }
  return seen;
}

/**
 * A heat grid restricted to the cells of `reachable` (walk grid cells, `factor` walk cells per heat cell side): cells
 * without any reachable walk cell are cleared, and the maximum is taken over the remaining ones.
 */
export function maskGrid(grid: HeatGrid, walk: WalkGrid, reachable: Uint8Array, factor: number): HeatGrid {
  const values = new Float32Array(grid.values.length);
  let max = 0;
  for (let j = 0; j < grid.height; j += 1) {
    for (let i = 0; i < grid.width; i += 1) {
      let inside = false;
      for (let y = j * factor; y < Math.min(walk.height, (j + 1) * factor) && !inside; y += 1) {
        for (let x = i * factor; x < Math.min(walk.width, (i + 1) * factor); x += 1) if (reachable[y * walk.width + x]) { inside = true; break; }
      }
      if (!inside) continue;
      const value = grid.values[j * grid.width + i]!;
      values[j * grid.width + i] = value;
      if (value > max) max = value;
    }
  }
  return { ...grid, values, max };
}

/** Length of a polyline (cm). */
export function pathLength(path: ReadonlyArray<readonly [number, number]>): number {
  let length = 0;
  for (let index = 1; index < path.length; index += 1) length += Math.hypot(path[index]![0] - path[index - 1]![0], path[index]![1] - path[index - 1]![1]);
  return length;
}
