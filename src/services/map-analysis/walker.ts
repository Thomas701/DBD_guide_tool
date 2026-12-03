/**
 * Walk mode on the navigation grid (scene frame: cm, Z up) instead of the visual meshes:
 * - obstacles are the game's collisions for the chosen role (the grid was built from them): a door frame without
 *   collision lets you through in both directions, decoration without collision never blocks;
 * - a capsule fits where the grid is walkable (clearance ≥ radius), steps up to the step height are climbed;
 * - stepping off a ledge falls under gravity (survivor landing stagger from the « Constantes » registry);
 * - windows, pallets and breakable walls are crossed through the interaction links of nav.json (vault, break),
 *   according to the current state of each object (scenario);
 * - dynamic obstacles (dropped pallets, intact walls, closed exit gates) block through `blocked`.
 * No game process is read: everything comes from the extracted navigation data.
 */
import type { WalkLayerData } from "./operations.js";

export interface WalkInteraction {
  /** Object id (scene object). */
  objectId: string;
  category: "vault" | "pallet" | "breakable";
  kind: "vault" | "drop" | "break";
  label: string;
  /** Link endpoints (node ids of the layer). */
  from: number;
  to: number;
  /** Seconds. */
  duration: number;
  /** State of the object after the interaction (drop → "dropped", break → "destroyed"), null when unchanged. */
  result: string | null;
}

export interface WalkAction {
  interaction: WalkInteraction;
  start: [number, number, number];
  end: [number, number, number];
  elapsed: number;
  /** Arc height (cm) of a vault. */
  arc: number;
}

export interface WalkState {
  x: number;
  y: number;
  /** Feet height (cm). */
  z: number;
  /** Current node, −1 while falling. */
  node: number;
  falling: boolean;
  verticalSpeed: number;
  fallStart: number;
  /** Seconds left of the landing stagger, and its total. */
  stagger: number;
  staggerTotal: number;
  action: WalkAction | null;
}

export interface LandingStagger { duration: number; stopFraction: number; timeLost: number }

const SUBSTEP = 8;

export class Walker {
  blocked: Uint8Array;
  interactions: WalkInteraction[] = [];

  constructor(readonly layer: WalkLayerData, private readonly gravity: number, private readonly landing: (height: number) => LandingStagger | null) {
    this.blocked = new Uint8Array(layer.floor.length);
  }

  private column(x: number, y: number): number {
    const { originX, originY, cellSize, width, height } = this.layer.spec;
    const cx = Math.floor((x - originX) / cellSize);
    const cy = Math.floor((y - originY) / cellSize);
    return cx < 0 || cy < 0 || cx >= width || cy >= height ? -1 : cy * width + cx;
  }

  nodePoint(node: number): [number, number, number] {
    const { originX, originY, cellSize, width } = this.layer.spec;
    let column = 0;
    // Binary search of the column whose range contains the node.
    let low = 0;
    let high = this.layer.columnStart.length - 2;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (this.layer.columnStart[middle]! <= node) { column = middle; low = middle + 1; } else high = middle - 1;
    }
    return [originX + ((column % width) + 0.5) * cellSize, originY + (Math.floor(column / width) + 0.5) * cellSize, this.layer.floor[node]!];
  }

  private usable(node: number): boolean {
    return this.layer.walkable[node] === 1 && this.blocked[node] !== 1;
  }

  /** Node of `column` connected to a node standing at `floor` with free space up to `ceiling` (step rule). */
  private connected(column: number, floor: number, ceiling: number): number {
    const { columnStart, floor: floors, ceiling: ceilings } = this.layer;
    const agent = this.layer.agent;
    let best = -1;
    let bestDifference = Infinity;
    for (let other = columnStart[column]!; other < columnStart[column + 1]!; other += 1) {
      const difference = Math.abs(floors[other]! - floor);
      if (difference > agent.stepHeight) continue;
      if (Math.min(ceiling, ceilings[other]!) - Math.max(floor, floors[other]!) < agent.height) continue;
      if (difference < bestDifference) { best = other; bestDifference = difference; }
    }
    return best;
  }

  /** Highest floor of `column` below `z` with room for the capsule up to `top` (falling / dropping target). */
  private floorBelow(column: number, z: number, top: number): number {
    const { columnStart, floor: floors, ceiling: ceilings } = this.layer;
    let best = -1;
    for (let other = columnStart[column]!; other < columnStart[column + 1]!; other += 1) {
      if (floors[other]! > z + 1) continue;
      if (ceilings[other]! < top) continue;
      if (best === -1 || floors[other]! > floors[best]!) best = other;
    }
    return best;
  }

  /**
   * Starting state near a point: nearest usable node, preferring the play area and floors below the point
   * (cameras above the map land on the ground, not on a roof far below them only when nothing else is close).
   */
  place(x: number, y: number, z: number, maxDistance = 1500): WalkState | null {
    const { originX, originY, cellSize, width, height } = this.layer.spec;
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
          const column = py * width + px;
          for (let node = this.layer.columnStart[column]!; node < this.layer.columnStart[column + 1]!; node += 1) {
            if (!this.usable(node)) continue;
            const horizontal = Math.hypot((px + 0.5) * cellSize + originX - x, (py + 0.5) * cellSize + originY - y);
            const vertical = this.layer.floor[node]! - z;
            const outside = this.layer.playable && !this.layer.playable[node] ? 2000 * 2000 : 0;
            const score = horizontal * horizontal + (vertical > 60 ? vertical * vertical * 9 : vertical * vertical * 0.05) + outside;
            if (score < bestScore) { bestScore = score; best = node; }
          }
        }
      }
    }
    if (best < 0) return null;
    const [nx, ny, nz] = this.nodePoint(best);
    return { x: nx, y: ny, z: nz, node: best, falling: false, verticalSpeed: 0, fallStart: nz, stagger: 0, staggerTotal: 0, action: null };
  }

  /** Speed factor of the landing stagger: stopped first, then slowed so that the lost time matches the registry. */
  staggerFactor(state: WalkState, stagger: LandingStagger | null = null): number {
    if (state.stagger <= 0 || state.staggerTotal <= 0) return 1;
    const info = stagger ?? { duration: state.staggerTotal, stopFraction: 0.25, timeLost: 0.625 };
    const elapsed = state.staggerTotal - state.stagger;
    if (elapsed < info.stopFraction * state.staggerTotal) return 0;
    // Remaining part: distance lost = timeLost − stopFraction of the duration.
    const remaining = 1 - info.stopFraction;
    return remaining > 0 ? Math.max(0, 1 - (info.timeLost - info.stopFraction) / remaining) : 1;
  }

  /** Advances the state by a horizontal velocity (cm/s) during `delta` seconds. */
  update(state: WalkState, vx: number, vy: number, delta: number): void {
    if (state.action) { this.advanceAction(state, delta); return; }
    if (state.stagger > 0) {
      const factor = this.staggerFactor(state);
      vx *= factor; vy *= factor;
      state.stagger = Math.max(0, state.stagger - delta);
    }
    const distance = Math.hypot(vx, vy) * delta;
    const steps = Math.max(1, Math.ceil(distance / SUBSTEP));
    const sx = (vx * delta) / steps;
    const sy = (vy * delta) / steps;
    for (let step = 0; step < steps; step += 1) {
      if (!this.tryMove(state, sx, sy)) {
        // Slide along the free axis.
        if (!this.tryMove(state, sx, 0)) this.tryMove(state, 0, sy);
      }
    }
    if (state.falling) this.fall(state, delta);
  }

  private tryMove(state: WalkState, dx: number, dy: number): boolean {
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return true;
    const x = state.x + dx;
    const y = state.y + dy;
    const target = this.column(x, y);
    if (target < 0) return false;
    if (state.falling) {
      // In the air: the capsule needs free space at its current height in the next column.
      const { columnStart, floor, ceiling } = this.layer;
      // Empty columns are the thin edges of rasterised faces: crossed in the air.
      if (columnStart[target] === columnStart[target + 1]) { state.x = x; state.y = y; return true; }
      for (let node = columnStart[target]!; node < columnStart[target + 1]!; node += 1) {
        if (floor[node]! <= state.z + this.layer.agent.stepHeight && ceiling[node]! >= state.z + this.layer.agent.height * 0.6) { state.x = x; state.y = y; return true; }
      }
      return false;
    }
    const current = this.column(state.x, state.y);
    if (target === current) { state.x = x; state.y = y; return true; }
    const floor = this.layer.floor[state.node]!;
    const next = this.connected(target, floor, this.layer.ceiling[state.node]!);
    if (next >= 0) {
      // Near a ledge the grid is eroded like near a wall: the capsule may still walk to the edge to step off.
      if (!this.usable(next) && (this.blocked[next] === 1 || !this.ledgeAhead(state.x, state.y, dx, dy, floor))) return false;
      state.x = x; state.y = y; state.node = next; state.z = this.layer.floor[next]!;
      return true;
    }
    // Ledge: a lower floor with open space up to the capsule's head (possibly beyond an empty column of the edge).
    const below = this.floorBelow(target, floor - this.layer.agent.stepHeight, floor + this.layer.agent.height);
    const empty = this.layer.columnStart[target] === this.layer.columnStart[target + 1];
    if ((below >= 0 && this.blocked[below] !== 1) || (empty && this.ledgeAhead(state.x, state.y, dx, dy, floor))) {
      state.x = x; state.y = y; state.node = -1;
      state.falling = true; state.verticalSpeed = 0; state.fallStart = floor;
      return true;
    }
    return false;
  }

  /**
   * True when the first column along the direction that is not at the current level opens onto a lower floor
   * (a ledge), false when it is a wall. Empty columns (edges of rasterised faces) are skipped.
   */
  private ledgeAhead(x: number, y: number, dx: number, dy: number, floor: number): boolean {
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) return false;
    const { agent, spec } = this.layer;
    for (let distance = spec.cellSize / 2; distance <= agent.radius + spec.cellSize * 3; distance += spec.cellSize / 2) {
      const column = this.column(x + (dx / length) * distance, y + (dy / length) * distance);
      if (column < 0) return false;
      if (this.layer.columnStart[column] === this.layer.columnStart[column + 1]) continue;
      const level = this.connected(column, floor, floor + agent.height + 1);
      if (level >= 0) continue;
      return this.floorBelow(column, floor - agent.stepHeight, floor + agent.height) >= 0;
    }
    return false;
  }

  private fall(state: WalkState, delta: number): void {
    state.verticalSpeed -= this.gravity * delta;
    const nextZ = state.z + state.verticalSpeed * delta;
    const column = this.column(state.x, state.y);
    let ground = column >= 0 ? this.floorBelow(column, state.z, state.z + 10) : -1;
    if (ground < 0) {
      // Empty column (edge of a rasterised face): land on the highest floor below within the capsule radius.
      const { cellSize } = this.layer.spec;
      const reach = Math.ceil(this.layer.agent.radius / cellSize);
      for (let oy = -reach; oy <= reach; oy += 1) for (let ox = -reach; ox <= reach; ox += 1) {
        const other = this.column(state.x + ox * cellSize, state.y + oy * cellSize);
        const candidate = other >= 0 ? this.floorBelow(other, Math.min(state.z, state.fallStart - this.layer.agent.stepHeight), state.z + 10) : -1;
        if (candidate >= 0 && (ground < 0 || this.layer.floor[candidate]! > this.layer.floor[ground]!)) ground = candidate;
      }
      if (ground >= 0 && nextZ <= this.layer.floor[ground]!) {
        const [nx, ny] = this.nodePoint(ground);
        state.x = nx; state.y = ny;
      }
    }
    if (ground >= 0 && nextZ <= this.layer.floor[ground]!) {
      state.z = this.layer.floor[ground]!;
      state.falling = false;
      state.verticalSpeed = 0;
      let node = ground;
      if (!this.usable(node)) {
        // Landed against a wall (clearance smaller than the radius): nearest usable node close by.
        const placed = this.place(state.x, state.y, state.z, 120);
        if (placed) { node = placed.node; state.x = placed.x; state.y = placed.y; state.z = placed.z; }
      }
      state.node = node;
      const stagger = this.landing(state.fallStart - state.z);
      if (stagger) { state.stagger = stagger.duration; state.staggerTotal = stagger.duration; }
      return;
    }
    state.z = ground < 0 && nextZ < -100000 ? state.z : nextZ;
  }

  /**
   * Interaction available from the current position: the link whose segment passes within 1 m of the feet, facing
   * its other end (direction of the view, horizontal).
   */
  nearby(state: WalkState, facingX: number, facingY: number): { interaction: WalkInteraction; target: [number, number, number] } | null {
    if (state.falling || state.action || state.node < 0) return null;
    let best: { interaction: WalkInteraction; target: [number, number, number] } | null = null;
    let bestDistance = 100;
    for (const interaction of this.interactions) {
      const a = this.nodePoint(interaction.from);
      const b = this.nodePoint(interaction.to);
      if (Math.abs(a[2] - state.z) > 120 && Math.abs(b[2] - state.z) > 120) continue;
      const [near, far] = Math.hypot(a[0] - state.x, a[1] - state.y) <= Math.hypot(b[0] - state.x, b[1] - state.y) ? [a, b] : [b, a];
      const distance = Math.hypot(near[0] - state.x, near[1] - state.y);
      if (distance > bestDistance) continue;
      const toFar = [far[0] - state.x, far[1] - state.y];
      const length = Math.hypot(toFar[0]!, toFar[1]!) || 1;
      if ((toFar[0]! * facingX + toFar[1]! * facingY) / length < 0.25) continue;
      best = { interaction, target: far };
      bestDistance = distance;
    }
    return best;
  }

  /** Starts an interaction: vaults move the capsule to the other side; drops and breaks keep it in place. */
  start(state: WalkState, interaction: WalkInteraction, target: [number, number, number]): void {
    const moves = interaction.kind === "vault";
    state.action = {
      interaction,
      start: [state.x, state.y, state.z],
      end: moves ? target : [state.x, state.y, state.z],
      elapsed: 0,
      arc: moves ? (interaction.category === "pallet" ? 50 : 70) : 0,
    };
  }

  private advanceAction(state: WalkState, delta: number): void {
    const action = state.action!;
    action.elapsed += delta;
    const t = Math.min(1, action.elapsed / Math.max(0.05, action.interaction.duration));
    state.x = action.start[0] + (action.end[0] - action.start[0]) * t;
    state.y = action.start[1] + (action.end[1] - action.start[1]) * t;
    state.z = action.start[2] + (action.end[2] - action.start[2]) * t + Math.sin(Math.PI * t) * action.arc;
    if (t < 1) return;
    state.action = null;
    const column = this.column(state.x, state.y);
    const node = column >= 0 ? this.connected(column, action.end[2], action.end[2] + this.layer.agent.height + 50) : -1;
    if (node >= 0) { state.node = node; state.z = this.layer.floor[node]!; }
    else { const placed = this.place(state.x, state.y, state.z, 150); if (placed) Object.assign(state, { ...placed, stagger: state.stagger, staggerTotal: state.staggerTotal }); }
  }
}
