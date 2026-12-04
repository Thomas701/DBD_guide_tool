/**
 * 2D plan of a procedural map: data format and seed reconstruction, shared by the build script (Node) and the
 * plan viewer (browser).
 *
 * A seed is described by choices only (which tile on which cell, which spawners are active, which actors are
 * placed where). Every Blueprint those choices can place is described once: its schematic sprite (top view of
 * its own collision, see scripts/maps/build-plan.mjs), its spawner slots and the actors attached to them, and the
 * potential locations it declares. Expanding a seed walks tile → slots → child actors, like CUE4Parse's
 * DeadByDaylightMapDto does for that seed (validated object by object on Garden of Joy and Coal Tower).
 *
 * Frames: matrices are Unreal row-major matrices with row vectors (p' = p · M), centimetres, X forward, Y right,
 * Z up. Plan coordinates are the scene frame of the 3D viewer: (x, −y, z).
 */

export const PLAN_SCHEMA_VERSION = 1;

/** 12 numbers: the first three rows of an Unreal 4×4 matrix (the last column is always 0, 0, 0, 1). */
export type PlanMatrix = readonly number[];

/** [slot name (index in strings), matrix, actor spawned when a tile activates the empty spawner (−1: none), children ([blueprint, matrix])]. */
export type PlanSlot = readonly [number, number, number, ReadonlyArray<readonly [number, number]>];

/** [category, matrix, weight]: a potential location declared by a Blueprint (spawner or tile spawn point). */
export type PlanPoint = readonly [string, number, number];

export interface PlanBlueprint {
  /** Class name (BP_…_C). */
  name: string;
  /** Category of a gameplay object (generator, hook, pallet…), absent for scenery. */
  category?: string;
  /** Atlas rectangle [x, y, width, height] and plan-frame position (cm, local) of its top-left corner [x, y]. */
  sprite?: readonly [number, number, number, number, number, number];
  slots?: readonly PlanSlot[];
  points?: readonly PlanPoint[];
}

/** [blueprint, matrix, explicit spawner states ([slot name, 0|1]), component variations ([slot name, blueprint])]. */
export type PlanPlacementState = readonly [number, number, ReadonlyArray<readonly [number, 0 | 1]>, ReadonlyArray<readonly [number, number]>];

export interface PlanSeed {
  seed: number;
  /** Tile states (indices in `tiles`). */
  t: readonly number[];
  /** Landmark quadrants (indices in `quadrants`). */
  q?: readonly number[];
  /** Basement and gameplay actors (indices in `actors`, sorted). */
  a: readonly number[];
  /** Generators placed by the generator before completion. */
  g: number;
  /** Generators added by the playable completion: positions (plan frame, cm). */
  add?: ReadonlyArray<readonly [number, number, number]>;
  /** Rules not met even after completion (codes of PLAYABILITY_RULES). */
  issues?: readonly string[];
}

export interface PlanPotential {
  /** Plan-frame position (cm). */
  p: readonly [number, number, number];
  /** Share of the seeds in which an object of this category occupies the location (0–1). */
  f: number;
}

export interface PlanSummary {
  seeds: number;
  playableBefore: number;
  playableAfter: number;
  generators: Record<string, number>;
  /** Potential locations per category, with the observed occupancy. */
  potential: Record<string, PlanPotential[]>;
  /** Distinct potential locations found after the first N seeds (coverage check). */
  coverage: ReadonlyArray<readonly [number, number]>;
  rules: PlayabilityRules;
}

export interface PlanFile {
  schemaVersion: typeof PLAN_SCHEMA_VERSION;
  mapId: string;
  build: string;
  generatedAt: string;
  /** Centimetres per pixel of the atlas and of the composed plan. */
  resolution: number;
  /** Plan-frame bounds of the composed image (cm). */
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  grid: { width: number; height: number; tileSize: number };
  /** Data atlas, and the colour atlas (same layout) when the build had the material colours. */
  atlas: { file: string; width: number; height: number; colors?: string };
  strings: readonly string[];
  matrices: readonly PlanMatrix[];
  blueprints: readonly PlanBlueprint[];
  tiles: readonly PlanPlacementState[];
  quadrants: readonly PlanPlacementState[];
  /** Actor placements shared by the seeds: [blueprint, matrix]. */
  actors: ReadonlyArray<readonly [number, number]>;
  seeds: readonly PlanSeed[];
  summary: PlanSummary;
  notice: string;
}

export interface PlanInstance {
  blueprint: number;
  /** Full 4×4 Unreal matrix. */
  matrix: number[];
}

export interface PlanObject {
  category: string;
  blueprint: number;
  /** Plan frame (cm). */
  position: [number, number, number];
  /** Yaw in the plan frame (radians, counter-clockwise from +x). */
  yaw: number;
  /** Added by the playable completion (not placed by the generator). */
  added?: boolean;
}

export function matrix4(plan: Pick<PlanFile, "matrices">, index: number): number[] {
  const m = plan.matrices[index];
  if (!m) throw new Error(`Matrice ${index} absente du plan.`);
  return [m[0]!, m[1]!, m[2]!, 0, m[3]!, m[4]!, m[5]!, 0, m[6]!, m[7]!, m[8]!, 0, m[9]!, m[10]!, m[11]!, 1];
}

/** a · b (apply a, then b) for 4×4 Unreal matrices. */
export function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      out[row * 4 + column] = a[row * 4]! * b[column]! + a[row * 4 + 1]! * b[4 + column]! + a[row * 4 + 2]! * b[8 + column]! + a[row * 4 + 3]! * b[12 + column]!;
    }
  }
  return out;
}

/** Plan-frame position of a matrix's origin. */
export function planPosition(m: readonly number[]): [number, number, number] {
  return [m[12]!, -m[13]!, m[14]!];
}

/** Plan-frame yaw of a matrix's X axis. */
export function planYaw(m: readonly number[]): number {
  return Math.atan2(-m[1]!, m[0]!);
}

const MAX_DEPTH = 8;

interface ExpandOptions {
  on?: ReadonlyMap<number, boolean>;
  variations?: ReadonlyMap<number, number>;
  tile?: boolean;
}

/**
 * Every Blueprint instance of a seed, with its world matrix. `visit` returns false to skip an instance's slots
 * (e.g. gameplay objects whose content is not drawn).
 */
export function expandSeed(plan: PlanFile, seed: PlanSeed, visit: (instance: PlanInstance) => boolean | void): void {
  const expand = (blueprint: number, matrix: number[], options: ExpandOptions, depth: number): void => {
    if (visit({ blueprint, matrix }) === false) return;
    const info = plan.blueprints[blueprint];
    if (!info?.slots || depth >= MAX_DEPTH) return;
    for (const [name, slotMatrix, spawn, children] of info.slots) {
      const variation = options.variations?.get(name);
      if (variation !== undefined) {
        expand(variation, multiply(matrix4(plan, slotMatrix), matrix), {}, depth + 1);
        continue;
      }
      const active = options.on?.get(name);
      if (active === false) continue;
      if (children.length) {
        for (const [child, childMatrix] of children) expand(child, multiply(matrix4(plan, childMatrix), matrix), {}, depth + 1);
      } else if (options.tile && active === true && spawn >= 0) {
        expand(spawn, multiply(matrix4(plan, slotMatrix), matrix), {}, depth + 1);
      }
    }
  };
  const placed = (state: PlanPlacementState | undefined, tile: boolean): void => {
    if (!state) return;
    const [blueprint, matrix, on, variations] = state;
    expand(blueprint, matrix4(plan, matrix), { on: new Map(on.map(([name, value]) => [name, value === 1])), variations: new Map(variations), tile }, 0);
  };
  for (const index of seed.t) placed(plan.tiles[index], true);
  for (const index of seed.q ?? []) placed(plan.quadrants[index], false);
  for (const index of seed.a) {
    const actor = plan.actors[index];
    if (actor) expand(actor[0], matrix4(plan, actor[1]), {}, 0);
  }
}

/** Gameplay objects of a seed (generators, hooks, pallets…), with the generators of the playable completion. */
export function seedObjects(plan: PlanFile, seed: PlanSeed, options: { playable?: boolean } = {}): PlanObject[] {
  const objects: PlanObject[] = [];
  expandSeed(plan, seed, ({ blueprint, matrix }) => {
    const category = plan.blueprints[blueprint]?.category;
    if (!category) return true;
    objects.push({ category, blueprint, position: planPosition(matrix), yaw: planYaw(matrix) });
    // The content of an object (a locker inside a locker group is a separate object) is still visited.
    return true;
  });
  if (options.playable) {
    const generator = plan.blueprints.findIndex((item) => item.category === "generator");
    for (const position of seed.add ?? []) objects.push({ category: "generator", blueprint: generator, position: [position[0], position[1], position[2]], yaw: 0, added: true });
  }
  return objects;
}

export interface PlayabilityRules {
  generators: number;
  exitGates: number;
  hatches: number;
  hooks: readonly [number, number] | null;
  totems: number;
  basements: number;
}

/** Match rules of a standard trial (1 killer, 4 survivors). Hooks: generation limits of the map. */
export function defaultRules(hooks: readonly [number, number] | null): PlayabilityRules {
  return { generators: 7, exitGates: 2, hatches: 1, hooks, totems: 5, basements: 1 };
}

export const PLAYABILITY_RULES: Record<string, string> = {
  generators: "Moins de 7 générateurs",
  exitGates: "Pas 2 portes de sortie",
  hatches: "Pas de trappe",
  hooks: "Nombre de crochets hors des limites de la map",
  totems: "Pas 5 totems",
  basements: "Pas de sous-sol",
};

/**
 * Objects per category. `hookPopulation` counts the hooks spread over the map (the population bounded by the
 * map's generation limits), without the fixed hooks of the basement.
 */
export function countCategories(objects: readonly PlanObject[], plan?: Pick<PlanFile, "blueprints">): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const object of objects) {
    counts[object.category] = (counts[object.category] ?? 0) + 1;
    if (object.category === "hook" && !/Basement/i.test(plan?.blueprints[object.blueprint]?.name ?? "")) counts.hookPopulation = (counts.hookPopulation ?? 0) + 1;
  }
  return counts;
}

/** Codes of the rules a configuration does not meet. */
export function playabilityIssues(counts: Readonly<Record<string, number>>, rules: PlayabilityRules): string[] {
  const issues: string[] = [];
  if ((counts.generator ?? 0) < rules.generators) issues.push("generators");
  if ((counts.exitGate ?? 0) !== rules.exitGates) issues.push("exitGates");
  if ((counts.hatch ?? 0) < rules.hatches) issues.push("hatches");
  const hooks = counts.hookPopulation ?? counts.hook ?? 0;
  if (rules.hooks && (hooks < rules.hooks[0] || hooks > rules.hooks[1])) issues.push("hooks");
  if ((counts.totem ?? 0) !== rules.totems) issues.push("totems");
  if ((counts.basement ?? 0) < rules.basements) issues.push("basements");
  return issues;
}

/**
 * Generators added to reach the match count. Candidates are the generator spawn points of the seed's tiles that
 * the generator left empty; like the generator's own fallback for the other populations (FProceduralPopulation:
 * "rejected" points taken back while the minimum is not reached), the point farthest from every generator already
 * placed is taken first. This is a rule of the tool, not a draw of the game.
 */
export function completeGenerators(placed: ReadonlyArray<readonly [number, number, number]>, candidates: ReadonlyArray<readonly [number, number, number]>, count: number): Array<[number, number, number]> {
  const chosen: Array<readonly [number, number, number]> = [...placed];
  const free = candidates.filter((candidate) => placed.every((other) => Math.hypot(candidate[0] - other[0], candidate[1] - other[1]) > 100));
  const added: Array<[number, number, number]> = [];
  while (chosen.length < count && free.length) {
    let best = 0;
    let bestDistance = -1;
    for (let index = 0; index < free.length; index += 1) {
      const point = free[index]!;
      const distance = chosen.length ? Math.min(...chosen.map((other) => Math.hypot(point[0] - other[0], point[1] - other[1], point[2] - other[2]))) : 0;
      if (distance > bestDistance) { bestDistance = distance; best = index; }
    }
    const [point] = free.splice(best, 1);
    added.push([point![0], point![1], point![2]]);
    chosen.push(point!);
  }
  return added;
}

/** Potential locations of one category declared by the Blueprints of a seed (plan frame). */
export function seedPoints(plan: PlanFile, seed: PlanSeed, category: string): Array<[number, number, number]> {
  const points: Array<[number, number, number]> = [];
  expandSeed(plan, seed, ({ blueprint, matrix }) => {
    for (const [pointCategory, pointMatrix] of plan.blueprints[blueprint]?.points ?? []) {
      if (pointCategory === category) points.push(planPosition(multiply(matrix4(plan, pointMatrix), matrix)));
    }
  });
  return points;
}

/**
 * Affine transform (canvas setTransform order a, b, c, d, e, f) drawing a Blueprint sprite of an instance on the
 * plan image: sprite pixel (i, j) ↔ local plan point (originX + i·r, originY − j·r) → world plan point → image
 * pixel ((x − minX) / r, (maxY − y) / r).
 */
export function spriteTransform(plan: Pick<PlanFile, "resolution" | "bounds">, sprite: readonly number[], m: readonly number[]): [number, number, number, number, number, number] {
  const r = plan.resolution;
  const originX = sprite[4]!;
  const originY = sprite[5]!;
  // Local plan (x, y) → world plan: xw = x·m0 − y·m4 + m12 ; yw = −(x·m1 − y·m5 + m13).
  // Local plan from sprite pixel: x = originX + i·r ; y = originY − j·r.
  // Image: u = (xw − minX)/r ; v = (maxY − yw)/r.
  const a = m[0]!;            // du/di
  const b = m[1]!;            // dv/di = −(dyw/di)/r·r = m1
  const c = m[4]!;            // du/dj = (−(−r)·m4)/r → m4
  const d = m[5]!;            // dv/dj
  const xw0 = originX * m[0]! - originY * m[4]! + m[12]!;
  const yw0 = -(originX * m[1]! - originY * m[5]! + m[13]!);
  return [a, b, c, d, (xw0 - plan.bounds.minX) / r, (plan.bounds.maxY - yw0) / r];
}

export interface PlanStyle {
  /** Colours of the game's materials (when the plan has them) instead of the schematic palette. */
  colors: boolean;
  relief: boolean;
  upperFloors: boolean;
  foliage: boolean;
  /** Playable area (pixels [x0, y0, x1, y1]): scenery outside is dimmed. */
  focus?: readonly [number, number, number, number] | undefined;
}

export const DEFAULT_PLAN_STYLE: PlanStyle = { colors: true, relief: true, upperFloors: true, foliage: true };

/** Obstacle classes of the plan legend (height above the floor, cm). */
export const OBSTACLE_CLASSES = [
  { id: "low", label: "Obstacle bas (< 90 cm)", min: 35, color: [143, 122, 82] },
  { id: "medium", label: "Obstacle moyen (90 cm – 1,8 m)", min: 90, color: [201, 164, 106] },
  { id: "wall", label: "Mur ou obstacle haut (> 1,8 m)", min: 180, color: [232, 228, 218] },
] as const;

/** Schematic colour of tree trunks. */
export const TREE_COLOR = [52, 92, 58] as const;

/**
 * Colours the composed data image of a seed (channels described in scripts/maps/build-plan.mjs) into RGBA.
 * With `colors` (composed colour image) and `style.colors`, each pixel takes the colour of the game's material seen
 * from above, shaded by the relief, with walls outlined so the layout stays readable; pixels without a known colour
 * keep the schematic palette. Pure function (no DOM): used by the viewer and by the build's previews.
 */
export function colorizePlan(data: ArrayLike<number>, width: number, height: number, style: PlanStyle = DEFAULT_PLAN_STYLE, colors?: ArrayLike<number> | null): Uint8ClampedArray {
  const useColors = Boolean(colors && style.colors);
  const obstacleAt = (x: number, y: number): number => (x < 0 || y < 0 || x >= width || y >= height ? 0 : data[(y * width + x) * 4 + 1]! * 2);
  const out = new Uint8ClampedArray(width * height * 4);
  const floorAt = (x: number, y: number, fallback: number): number => {
    if (x < 0 || y < 0 || x >= width || y >= height) return fallback;
    const value = data[(y * width + x) * 4]!;
    return value ? value * 20 : fallback;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!, a = data[p + 3]!;
      if (!a) { out[p + 3] = 0; continue; }
      const obstacle = g * 2;
      let color: [number, number, number];
      const wallClass = obstacle >= 35 ? [...OBSTACLE_CLASSES].reverse().find((item) => obstacle >= item.min) : undefined;
      const material = useColors && colors![p + 3] ? [colors![p]!, colors![p + 1]!, colors![p + 2]!] as [number, number, number] : null;
      if (material) {
        color = material;
        if (style.relief && r && !wallClass) {
          const z = r * 20;
          const dzdx = (floorAt(x + 1, y, z) - floorAt(x - 1, y, z)) / 25;
          const dzdy = (floorAt(x, y + 1, z) - floorAt(x, y - 1, z)) / 25;
          const shade = Math.max(0.6, Math.min(1.4, 1 + (-dzdx - dzdy) * 0.3));
          color = [color[0] * shade, color[1] * shade, color[2] * shade];
        }
        if (wallClass) {
          // Obstacles stay readable on any ground: their material colour lightened towards the schematic colour of
          // their class (walls almost white, as in the schematic plan).
          // Tree trunks lean towards the schematic tree green instead.
          const [mix, target] = b === 200 ? [0.5, TREE_COLOR] : [wallClass.id === "wall" ? 0.6 : wallClass.id === "medium" ? 0.35 : 0.15, wallClass.color];
          color = [color[0] * (1 - mix) + target[0] * mix, color[1] * (1 - mix) + target[1] * mix, color[2] * (1 - mix) + target[2] * mix];
        } else {
          // Dark edge on the ground along walls and high obstacles (like a cast shadow), so thin walls stand out.
          const higher = Math.max(obstacleAt(x - 1, y), obstacleAt(x + 1, y), obstacleAt(x, y - 1), obstacleAt(x, y + 1));
          if (higher - obstacle >= 90) color = [color[0] * 0.5, color[1] * 0.5, color[2] * 0.5];
        }
      } else if (wallClass && b === 200) {
        color = [...TREE_COLOR];
      } else if (wallClass) {
        color = [wallClass.color[0], wallClass.color[1], wallClass.color[2]];
      } else {
        const z = r ? r * 20 : 2000;
        // Elevation tint (−2 m … +6 m around the ground) and hill shading (light from the north-west).
        const t = Math.max(0, Math.min(1, (z - 1800) / 800));
        color = [44 + 30 * t, 56 + 30 * t, 50 + 22 * t];
        if (style.relief && r) {
          const dzdx = (floorAt(x + 1, y, z) - floorAt(x - 1, y, z)) / 25;
          const dzdy = (floorAt(x, y + 1, z) - floorAt(x, y - 1, z)) / 25;
          const shade = Math.max(0.55, Math.min(1.45, 1 + (-dzdx - dzdy) * 0.35));
          color = [color[0] * shade, color[1] * shade, color[2] * shade];
        }
        if (obstacle > 0) color = [color[0] * 0.85, color[1] * 0.85, color[2] * 0.85];
      }
      if (style.foliage && b === 100 && !wallClass && !material) color = [color[0] * 0.7 + 40 * 0.3, color[1] * 0.7 + 110 * 0.3, color[2] * 0.7 + 50 * 0.3];
      if (style.upperFloors && b === 255 && !wallClass && ((x + y) & 7) < 2) color = [color[0] * 0.6 + 120 * 0.4, color[1] * 0.6 + 170 * 0.4, color[2] * 0.6 + 220 * 0.4];
      if (style.focus && (x < style.focus[0] || y < style.focus[1] || x >= style.focus[2] || y >= style.focus[3])) {
        const grey = (color[0] + color[1] + color[2]) / 3;
        color = [grey * 0.45 + 14, grey * 0.45 + 16, grey * 0.45 + 18];
      }
      out[p] = color[0]; out[p + 1] = color[1]; out[p + 2] = color[2]; out[p + 3] = 255;
    }
  }
  return out;
}

/** Pixel rectangle of the tile grid (the playable area) in the plan image. */
export function gridRect(plan: Pick<PlanFile, "bounds" | "resolution" | "grid">): [number, number, number, number] {
  const halfWidth = (plan.grid.width * plan.grid.tileSize) / 2;
  const halfHeight = (plan.grid.height * plan.grid.tileSize) / 2;
  const r = plan.resolution;
  return [Math.round((-halfWidth - plan.bounds.minX) / r), Math.round((plan.bounds.maxY - halfHeight) / r), Math.round((halfWidth - plan.bounds.minX) / r), Math.round((plan.bounds.maxY + halfHeight) / r)];
}

/** Plan image size (pixels). */
export function planImageSize(plan: Pick<PlanFile, "bounds" | "resolution">): { width: number; height: number } {
  return { width: Math.ceil((plan.bounds.maxX - plan.bounds.minX) / plan.resolution), height: Math.ceil((plan.bounds.maxY - plan.bounds.minY) / plan.resolution) };
}

/**
 * Composes the data image of a seed without a canvas (per-channel maximum, nearest pixel): used by tests and
 * previews. The viewer does the same with canvas "lighten" compositing.
 */
export function composeData(plan: PlanFile, atlas: { data: ArrayLike<number>; width: number; colors?: ArrayLike<number> | null }, seed: PlanSeed): { data: Uint8ClampedArray; width: number; height: number; colors: Uint8ClampedArray | null } {
  const { width, height } = planImageSize(plan);
  const data = new Uint8ClampedArray(width * height * 4);
  // Colours: the highest surface wins (its height comes from the data channels: floor + obstacle, plus the
  // instance's height; a coloured pixel without collision lies at the instance's origin). Ties go to the instance
  // drawn last (children after their parent).
  const sourceColors = atlas.colors ?? null;
  const colors = sourceColors ? new Uint8ClampedArray(width * height * 4) : null;
  const top = sourceColors ? new Float32Array(width * height).fill(-Infinity) : null;
  expandSeed(plan, seed, ({ blueprint, matrix }) => {
    const sprite = plan.blueprints[blueprint]?.sprite;
    if (!sprite) return;
    const [sx, sy, sw, sh] = sprite;
    const [a, b, c, d, e, f] = spriteTransform(plan, sprite, matrix);
    // Inverse mapping over the destination box (no holes when rotated).
    const corners = [[0, 0], [sw, 0], [0, sh], [sw, sh]].map(([i, j]) => [a * i! + c * j! + e, b * i! + d * j! + f]);
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map((point) => point[0]!))));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...corners.map((point) => point[0]!))));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map((point) => point[1]!))));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...corners.map((point) => point[1]!))));
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-9) return;
    const z0 = matrix[14]!;
    for (let v = y0; v <= y1; v += 1) {
      for (let u = x0; u <= x1; u += 1) {
        const du = u + 0.5 - e, dv = v + 0.5 - f;
        const i = Math.floor((d * du - c * dv) / det);
        const j = Math.floor((-b * du + a * dv) / det);
        if (i < 0 || j < 0 || i >= sw || j >= sh) continue;
        const source = ((sy + j) * atlas.width + sx + i) * 4;
        const target = (v * width + u) * 4;
        if (sourceColors && sourceColors[source + 3]) {
          const floor = atlas.data[source + 3] && atlas.data[source] ? atlas.data[source]! * 20 - 2000 : 0;
          const z = z0 + floor + (atlas.data[source + 3] ? atlas.data[source + 1]! * 2 : 0);
          if (z >= top![target / 4]!) {
            top![target / 4] = z;
            colors![target] = sourceColors[source]!; colors![target + 1] = sourceColors[source + 1]!; colors![target + 2] = sourceColors[source + 2]!; colors![target + 3] = 255;
          }
        }
        if (!atlas.data[source + 3]) continue;
        for (let channel = 0; channel < 4; channel += 1) if (atlas.data[source + channel]! > data[target + channel]!) data[target + channel] = atlas.data[source + channel]!;
      }
    }
  });
  return { data, width, height, colors };
}
