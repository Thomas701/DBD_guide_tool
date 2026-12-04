/**
 * 2D plan of a procedural map (public viewer): schematic sprites of every Blueprint, pre-generated seeds, playable
 * completion and potential locations.
 *
 *   node scripts/maps/build-plan.mjs --maps Mtr_Level_1,Ind_CoalTower [--seeds 1-1000] [--skip-export] [--jobs 4]
 *   node scripts/maps/build-plan.mjs --all [--seeds 1-1000] [--jobs 4]
 *
 * Requires the extractor (dbd-extractor export-plan, read-only) and the engine compiled by `npm run build:data`.
 *
 * Output: .data/maps/web/<Map>/plan/plan.json + atlas.png (served locally; published only after validation, see
 * docs/maps/HOSTING.md).
 *
 * Sprites are the plan's own drawing, computed from the collision the game uses for movement: no texture, no
 * render mesh is published. Each sprite pixel (12.5 cm) holds:
 *   R  floor height (walkable surfaces, 20 cm steps, 1 = −20 m), 0 = no floor in this Blueprint;
 *   G  height of the obstacle above the floor (2 cm steps, cut at 2 m), 0 = none;
 *   B  255 = walkable floor above (upper storey), 200 = the obstacle is vegetation (tree trunk), 100 = soft
 *      occluder (foliage), 0 = none;
 *   A  255 where the Blueprint has collision.
 * The viewer composes the sprites of a seed with a per-channel maximum ("lighten") and colours the result.
 *
 * Colours (colors.png, same layout as atlas.png): for each sprite pixel, the colour of the highest visible surface
 * under the plan cut (the floor, the top of a wall or of a prop below 2 m: roofs and canopies are cut away). Each
 * material is a single flat colour, the average of its base colour texture computed by the extractor
 * (tools/dbd-extractor/PlanColors.cs): no texture is published. A = 255 where a colour is known.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { CATEGORIES } from "./lib/classify.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE = join(root, "dist/src/services");
export const RESOLUTION = 12.5;
const SAMPLE_STEP = RESOLUTION / 2;
const OBSTACLE_MIN = 12;
/** Plan cut: geometry from OBSTACLE_MIN to OBSTACLE_MAX above the floor is an obstacle (walls reach it, roofs do not). */
const OBSTACLE_MAX = 200;
const UPPER_MIN = 220;
const UPPER_MAX = 900;
/** Walkable surfaces up to this height above the terrain, over at least RAISED_AREA, are floors (cm, cm²). */
const RAISED_MAX = 160;
const RAISED_AREA = 12 * 100 * 100;
const MAX_SPRITE = 1600;

/** Category of a gameplay class (the gate is the "Escape" actor; "ExitGate" is the building around it). */
export function categoryOf(className) {
  // BP_Escape01_C, BP_MTR_Escape_01_C, BP_FRM_Escape01_C… : at most one realm prefix (never the BP_TL_…Escape…
  // tiles, the BP_UBA_GlowingPlant_Escape01_C scenery nor BP_EscapeBlocker_C).
  if (/^BP_(?:[A-Za-z]+_)?Escape_?\d+_C$/i.test(className) && !/^BP_TL_/i.test(className)) return "exitGate";
  if (/ExitGate/i.test(className)) return null;
  return CATEGORIES.find((category) => category.classes.test(className))?.id ?? null;
}

/** Category of a spawn point ("tile" TileSpawnPoint type / "actor" ActorSpawner type). */
export function pointCategory(kind, type) {
  if (kind === "tile") return { InteractableObject: "generator", Survivor: "survivorSpawn", Killer: "killerSpawn" }[type] ?? null;
  return { MeatLocker_Small: "hook", Searchable: "chest", Hatch: "hatch", Bookshelves: "pallet", Totems: "totem", BreakableWalls: "breakable" }[type] ?? null;
}

async function engine() {
  if (!existsSync(join(ENGINE, "map-plan/plan.js"))) throw new Error("Moteur non compilé : lancez `npm run build:data`.");
  const load = (name) => import(pathToFileURL(join(ENGINE, name)).href);
  const [geometry, profiles, movement, plan] = await Promise.all([
    load("map-analysis/collision-geometry.js"), load("map-analysis/collision-profiles.js"), load("map-analysis/profiles.js"), load("map-plan/plan.js"),
  ]);
  return { geometry, profiles, movement, plan };
}

/** Collision shapes of a component: { positions, indices, matrix } (Unreal frame, matrix local → Blueprint). */
function componentShapes(component, meshes, geometry) {
  const { boxMesh, capsuleMesh, multiply, translation } = geometry;
  const shapes = [];
  const worlds = component.instances ?? [component.matrix];
  if (component.kind === "box") {
    const [x, y, z] = component.size;
    for (const world of worlds) shapes.push({ ...boxMesh(x, y, z), matrix: world });
    return shapes;
  }
  if (component.kind === "sphere") {
    for (const world of worlds) shapes.push({ ...capsuleMesh(component.size[0], 0), matrix: world });
    return shapes;
  }
  if (component.kind === "capsule") {
    const [radius, halfHeight] = component.size;
    for (const world of worlds) shapes.push({ ...capsuleMesh(radius, Math.max(0, halfHeight - radius)), matrix: world });
    return shapes;
  }
  const mesh = meshes[component.mesh];
  if (!mesh) return shapes;
  if (mesh.traceFlag === "CTF_UseComplexAsSimple" && component.kind !== "skeletal") {
    if (mesh.render) for (const world of worlds) shapes.push({ positions: mesh.render.positions, indices: mesh.render.indices, matrix: world });
    return shapes;
  }
  for (const world of worlds) {
    for (const box of mesh.boxes ?? []) shapes.push({ ...boxMesh(box.size[0] / 2, box.size[1] / 2, box.size[2] / 2), matrix: multiply(box.matrix, world) });
    for (const [x, y, z, radius] of mesh.spheres ?? []) shapes.push({ ...capsuleMesh(radius, 0), matrix: multiply(translation(x, y, z), world) });
    for (const capsule of mesh.capsules ?? []) shapes.push({ ...capsuleMesh(capsule.radius, capsule.length / 2), matrix: multiply(capsule.matrix, world) });
    for (const convex of mesh.convex ?? []) if (convex.indices?.length) shapes.push({ positions: convex.vertices, indices: convex.indices, matrix: multiply(convex.matrix, world) });
  }
  return shapes;
}

const VEGETATION_ASSET = /\/_Foliage\/|\/Vegetations?\/|Tree|Bush|Plant|Pine|Birch|Trunk/i;
const SOLID_GAMEPLAY = new Set(["generator", "locker", "chest", "hook", "totem", "exitGate"]);
/** Objects drawn as icons by the viewer: their collision is left out of the sprites. */
const ICON_ONLY = new Set(["pallet", "hatch"]);

/**
 * Triangles of a Blueprint's own collision, in its local plan frame (x, −y, z), with a kind per triangle:
 * 1 blocking, 2 blocking + walkable surface, 3 soft occluder (foliage), 4 blocking vegetation (tree trunks).
 */
function blueprintTriangles(info, meshes, context) {
  const { geometry, profiles, config } = context;
  const category = categoryOf(info.name);
  const vertices = [];
  const kinds = [];
  if (category && ICON_ONLY.has(category)) return { vertices: new Float32Array(), kinds: new Uint8Array() };
  for (const component of info.collision ?? []) {
    const settings = component.collision ?? { profile: null };
    const leaf = component.path.split("/").at(-1) ?? "";
    if (/Broken/i.test(component.mesh ?? "") || /^ColliderDown_Pawn/.test(leaf)) continue;
    if (category === "vault" && component.kind === "box") continue;
    const resolved = profiles.resolveCollision(config, settings);
    let blocks = resolved ? profiles.blocksPawn(config, resolved, "SurvivorPawn") : false;
    if (component.kind === "skeletal" && category && SOLID_GAMEPLAY.has(category) && (!resolved || settings.origin !== "component")) blocks = true;
    const soft = !blocks && resolved && profiles.hasQueries(resolved.enabled) && resolved.response("Visibility") === "Overlap" && /Foliage/i.test(settings.profile ?? "");
    if (!blocks && !soft) continue;
    const walkableProfile = blocks && resolved ? profiles.isWalkableSurface(config, resolved) : false;
    const vegetation = blocks && VEGETATION_ASSET.test(component.mesh ?? "") && !/Rock|Boulder|Stump|Cliff/i.test(component.mesh ?? "");
    for (const shape of componentShapes(component, meshes, geometry)) {
      const { positions, indices, matrix } = shape;
      const points = [];
      for (let index = 0; index < positions.length; index += 3) {
        const [x, y, z] = geometry.transformPoint(matrix, positions[index], positions[index + 1], positions[index + 2]);
        points.push(x, -y, z);
      }
      for (let index = 0; index + 2 < indices.length; index += 3) {
        const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
        vertices.push(points[a], points[a + 1], points[a + 2], points[b], points[b + 1], points[b + 2], points[c], points[c + 1], points[c + 2]);
        kinds.push(soft ? 3 : vegetation ? 4 : walkableProfile ? 2 : 1);
      }
    }
  }
  return { vertices: Float32Array.from(vertices), kinds: Uint8Array.from(kinds) };
}

/**
 * Render triangles of a Blueprint's visible static meshes (its own components, not its child actors) in its local
 * plan frame, with the colour of their material: { vertices: Float32Array (9 per triangle), colors: Uint8Array
 * (3 per triangle) }. Sections whose material has no colour (glass, light cones, decals without texture) are left
 * out.
 */
function blueprintColorTriangles(info, exportData, geometry) {
  const vertices = [];
  const colors = [];
  const category = categoryOf(info.name);
  if (!exportData.renders || (category && ICON_ONLY.has(category))) return { vertices: new Float32Array(), colors: new Uint8Array() };
  for (const component of info.collision ?? []) {
    if (!component.materials || !component.mesh || /Broken/i.test(component.mesh)) continue;
    const render = exportData.renders[component.mesh];
    if (!render) continue;
    const sections = [];
    for (let index = 0; index + 2 < render.sections.length; index += 3) {
      const color = exportData.materials[component.materials[render.sections[index + 2]] ?? ""];
      if (color) sections.push([render.sections[index], render.sections[index + 1], color]);
    }
    if (!sections.length) continue;
    for (const world of component.instances ?? [component.matrix]) {
      const points = new Float32Array(render.positions.length);
      for (let index = 0; index < render.positions.length; index += 3) {
        const [x, y, z] = geometry.transformPoint(world, render.positions[index], render.positions[index + 1], render.positions[index + 2]);
        points[index] = x; points[index + 1] = -y; points[index + 2] = z;
      }
      for (const [first, count, color] of sections) {
        for (let triangle = 0; triangle < count; triangle += 1) {
          for (let corner = 0; corner < 3; corner += 1) {
            const vertex = render.indices[first + triangle * 3 + corner] * 3;
            vertices.push(points[vertex], points[vertex + 1], points[vertex + 2]);
          }
          colors.push(color[0], color[1], color[2]);
        }
      }
    }
  }
  return { vertices: Float32Array.from(vertices), colors: Uint8Array.from(colors) };
}

/** Calls visit(x, y, z, triangle) for points covering each coloured triangle every SAMPLE_STEP. */
function sampleColorTriangles({ vertices, colors }, visit) {
  const count = colors.length / 3;
  for (let t = 0; t < count; t += 1) {
    const o = t * 9;
    const ax = vertices[o], ay = vertices[o + 1], az = vertices[o + 2];
    const ux = vertices[o + 3] - ax, uy = vertices[o + 4] - ay, uz = vertices[o + 5] - az;
    const vx = vertices[o + 6] - ax, vy = vertices[o + 7] - ay, vz = vertices[o + 8] - az;
    // Seen from above: only the horizontal extent matters (vertical faces are covered by their edges).
    const longest = Math.max(Math.hypot(ux, uy), Math.hypot(vx, vy), Math.hypot(vx - ux, vy - uy));
    if (longest > MAX_SPRITE * RESOLUTION) { skippedHuge += 1; continue; }
    const n = Math.max(1, Math.ceil(longest / SAMPLE_STEP));
    for (let i = 0; i <= n; i += 1) {
      for (let j = 0; i + j <= n; j += 1) {
        const s = i / n, r = j / n;
        visit(ax + ux * s + vx * r, ay + uy * s + vy * r, az + uz * s + vz * r, t);
      }
    }
  }
}

/** Triangles skipped by sampleTriangles because they are larger than a sprite (reported by --verbose). */
let skippedHuge = 0;

/** Calls visit(x, y, z, walkable, kind) for points covering each triangle every SAMPLE_STEP. */
function sampleTriangles({ vertices, kinds }, slopeCos, visit) {
  for (let t = 0; t < kinds.length; t += 1) {
    const o = t * 9;
    const ax = vertices[o], ay = vertices[o + 1], az = vertices[o + 2];
    const bx = vertices[o + 3], by = vertices[o + 4], bz = vertices[o + 5];
    const cx = vertices[o + 6], cy = vertices[o + 7], cz = vertices[o + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-6) continue;
    const kind = kinds[t];
    const walkable = kind === 2 && Math.abs(nz) / length >= slopeCos;
    const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(cx - bx, cy - by, cz - bz));
    // Triangles larger than a whole sprite (> 200 m: kill / blocking volumes around the map, e.g. Eclipse courtyard)
    // say nothing about a 16 m tile and would need ~10⁹ samples: skipped.
    if (longest > MAX_SPRITE * RESOLUTION) { skippedHuge += 1; continue; }
    const n = Math.max(1, Math.ceil(longest / SAMPLE_STEP));
    for (let i = 0; i <= n; i += 1) {
      for (let j = 0; i + j <= n; j += 1) {
        const s = i / n, r = j / n;
        visit(ax + ux * s + vx * r, ay + uy * s + vy * r, az + uz * s + vz * r, walkable, kind);
      }
    }
  }
}

/**
 * Schematic sprite of a Blueprint (RGBA, see the header) or null when it has no collision.
 * `terrain`: floors are measured from this Blueprint's own lowest walkable surface (tiles, quadrants, basement);
 * otherwise from its origin (props and walls stand on the terrain of their tile).
 */
function rasterize(triangles, slopeCos, terrain, groundCell = 0, colorTriangles = null) {
  const colored = Boolean(colorTriangles?.colors.length);
  if (!triangles.kinds.length && !groundCell && !colored) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  // The sprite spans the collision; a Blueprint without collision (decoration) spans its coloured geometry, at most
  // two tiles wide.
  const v = triangles.kinds.length || groundCell || !colored ? triangles.vertices : colorTriangles.vertices;
  for (let index = 0; index < v.length; index += 3) {
    minX = Math.min(minX, v[index]); maxX = Math.max(maxX, v[index]);
    minY = Math.min(minY, v[index + 1]); maxY = Math.max(maxY, v[index + 1]);
  }
  if (v === colorTriangles?.vertices) { minX = Math.max(minX, -1600); maxX = Math.min(maxX, 1600); minY = Math.max(minY, -1600); maxY = Math.min(maxY, 1600); }
  // A tile always spans its cell (its ground may be missing, see GROUND_FALLBACK below).
  if (groundCell) {
    minX = Math.min(minX, -groundCell / 2); maxX = Math.max(maxX, groundCell / 2 - RESOLUTION / 2);
    minY = Math.min(minY, -groundCell / 2 + RESOLUTION / 2); maxY = Math.max(maxY, groundCell / 2);
  }
  const half = (MAX_SPRITE * RESOLUTION) / 2;
  minX = Math.max(minX, -half); maxX = Math.min(maxX, half); minY = Math.max(minY, -half); maxY = Math.min(maxY, half);
  if (!(maxX > minX) || !(maxY > minY)) return null;
  const originX = Math.floor(minX / RESOLUTION) * RESOLUTION;
  const originY = Math.ceil(maxY / RESOLUTION) * RESOLUTION;
  const width = Math.min(MAX_SPRITE, Math.floor((maxX - originX) / RESOLUTION) + 1);
  const height = Math.min(MAX_SPRITE, Math.floor((originY - minY) / RESOLUTION) + 1);
  const size = width * height;
  const pixel = (x, y) => {
    const i = Math.floor((x - originX) / RESOLUTION);
    const j = Math.floor((originY - y) / RESOLUTION);
    return i < 0 || j < 0 || i >= width || j >= height ? -1 : j * width + i;
  };
  // Floor: the lowest walkable surface of the Blueprint (terrain), raised to the highest walkable surface just
  // above it (≤ RAISED_MAX) where that surface is large (house floors, platforms, porches): small raised surfaces
  // (crates, rocks) stay obstacles. Blueprints without terrain measure from their origin.
  const lowest = new Float32Array(size).fill(Infinity);
  if (terrain) sampleTriangles(triangles, slopeCos, (x, y, z, walkable) => {
    if (!walkable) return;
    const p = pixel(x, y);
    if (p >= 0 && z < lowest[p]) lowest[p] = z;
  });
  const baseOf = (p) => (Number.isFinite(lowest[p]) ? lowest[p] : 0);
  const raised = new Float32Array(size).fill(-Infinity);
  sampleTriangles(triangles, slopeCos, (x, y, z, walkable) => {
    if (!walkable) return;
    const p = pixel(x, y);
    if (p < 0) return;
    const relative = z - baseOf(p);
    if (relative > OBSTACLE_MIN && relative <= RAISED_MAX && z > raised[p]) raised[p] = z;
  });
  const floor = new Float32Array(size);
  for (let p = 0; p < size; p += 1) floor[p] = Number.isFinite(lowest[p]) ? lowest[p] : NaN;
  const visited = new Uint8Array(size);
  for (let start = 0; start < size; start += 1) {
    if (visited[start] || !Number.isFinite(raised[start])) continue;
    const region = [start];
    visited[start] = 1;
    for (let cursor = 0; cursor < region.length; cursor += 1) {
      const p = region[cursor];
      const x = p % width;
      for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
        if (q < 0 || q >= size || visited[q] || !Number.isFinite(raised[q]) || Math.abs(raised[q] - raised[p]) > 40) continue;
        visited[q] = 1;
        region.push(q);
      }
    }
    if (region.length * RESOLUTION * RESOLUTION >= RAISED_AREA) for (const p of region) floor[p] = raised[p];
  }
  const covered = new Uint8Array(size);
  // GROUND_FALLBACK: some tiles hold no ground of their own (e.g. the Garden of Joy shack: only the building). Under
  // half of the cell covered by a floor → flat ground at the tile's level where nothing else is.
  if (groundCell) {
    const cellPixels = [];
    for (let y = groundCell / 2 - RESOLUTION / 2; y > -groundCell / 2; y -= RESOLUTION) {
      for (let x = -groundCell / 2 + RESOLUTION / 2; x < groundCell / 2; x += RESOLUTION) {
        const p = pixel(x, y);
        if (p >= 0) cellPixels.push(p);
      }
    }
    const withFloor = cellPixels.filter((p) => !Number.isNaN(floor[p])).length;
    if (withFloor < cellPixels.length / 2) for (const p of cellPixels) if (Number.isNaN(floor[p])) { floor[p] = 0; covered[p] = 1; }
  }
  const obstacle = new Float32Array(size);
  const upper = new Uint8Array(size);
  sampleTriangles(triangles, slopeCos, (x, y, z, walkable, kind) => {
    const p = pixel(x, y);
    if (p < 0) return;
    covered[p] = 1;
    const base = Number.isNaN(floor[p]) ? 0 : floor[p];
    const relative = z - base;
    if (kind === 3) { if (relative > 0 && relative <= OBSTACLE_MAX && upper[p] < 100) upper[p] = 100; return; }
    if (walkable && relative >= UPPER_MIN && relative <= UPPER_MAX) upper[p] = 255;
    // Walls are sampled on their faces: a wall rising above the cut has samples at every height, so this band
    // test marks it (as a 2 m obstacle); a roof or eaves alone (no sample below the cut) is not an obstacle.
    if (relative > OBSTACLE_MIN && relative <= OBSTACLE_MAX) {
      obstacle[p] = Math.max(obstacle[p], Math.min(OBSTACLE_MAX, relative));
      if (kind === 4 && upper[p] < 200) upper[p] = 200;
    }
  });
  // Pixels holding only a roof (no obstacle, no floor, no upper storey) are left empty.
  const data = Buffer.alloc(size * 4);
  let any = false;
  for (let p = 0; p < size; p += 1) {
    const hasFloor = !Number.isNaN(floor[p]);
    const r = hasFloor ? Math.max(1, Math.min(255, Math.round((floor[p] + 2000) / 20))) : 0;
    const g = obstacle[p] > 0 ? Math.max(1, Math.min(100, Math.round(obstacle[p] / 2))) : 0;
    const b = upper[p];
    if (!covered[p] || (!r && !g && !b)) continue;
    data[p * 4] = r; data[p * 4 + 1] = g; data[p * 4 + 2] = b; data[p * 4 + 3] = 255;
    any = true;
  }
  // Colour of the highest visible surface under the plan cut (measured from the floor like the obstacles).
  const colors = Buffer.alloc(size * 4);
  if (colored) {
    const top = new Float32Array(size).fill(-Infinity);
    sampleColorTriangles(colorTriangles, (x, y, z, triangle) => {
      const p = pixel(x, y);
      if (p < 0) return;
      const base = Number.isNaN(floor[p]) ? 0 : floor[p];
      if (z - base > OBSTACLE_MAX || z <= top[p]) return;
      top[p] = z;
      colors[p * 4] = colorTriangles.colors[triangle * 3];
      colors[p * 4 + 1] = colorTriangles.colors[triangle * 3 + 1];
      colors[p * 4 + 2] = colorTriangles.colors[triangle * 3 + 2];
      colors[p * 4 + 3] = 255;
      any = true;
    });
  }
  return any ? { width, height, originX, originY, data, colors: colored ? colors : null } : null;
}

/** Shelf packing of sprites into an atlas (max width 4096). */
function pack(sprites) {
  const order = sprites.map((sprite, index) => ({ sprite, index })).filter((item) => item.sprite).sort((a, b) => b.sprite.height - a.sprite.height || b.sprite.width - a.sprite.width);
  const area = order.reduce((sum, item) => sum + (item.sprite.width + 1) * (item.sprite.height + 1), 0);
  const width = Math.min(4096, Math.max(256, 2 ** Math.ceil(Math.log2(Math.sqrt(area) * 1.15))));
  let x = 0, y = 0, shelf = 0;
  const places = new Map();
  for (const { sprite, index } of order) {
    if (x + sprite.width > width) { x = 0; y += shelf + 1; shelf = 0; }
    places.set(index, [x, y]);
    x += sprite.width + 1;
    shelf = Math.max(shelf, sprite.height);
  }
  const height = y + shelf + 1;
  const atlas = Buffer.alloc(width * height * 4);
  const colors = Buffer.alloc(width * height * 4);
  for (const [index, [px, py]] of places) {
    const sprite = sprites[index];
    for (let row = 0; row < sprite.height; row += 1) {
      sprite.data.copy(atlas, ((py + row) * width + px) * 4, row * sprite.width * 4, (row + 1) * sprite.width * 4);
      sprite.colors?.copy(colors, ((py + row) * width + px) * 4, row * sprite.width * 4, (row + 1) * sprite.width * 4);
    }
  }
  return { width, height, atlas, colors, places };
}

const round = (value, digits) => { const factor = 10 ** digits; const rounded = Math.round(value * factor) / factor; return Object.is(rounded, -0) ? 0 : rounded; };

/** Compacts the export of one map into the plan file (without sprites). */
export function compact(exportData, { mapId, hooks }) {
  const blueprintKeys = Object.keys(exportData.blueprints);
  const blueprintIndex = new Map(blueprintKeys.map((key, index) => [key, index]));
  const strings = [];
  const stringIndex = new Map();
  const str = (value) => { let index = stringIndex.get(value); if (index === undefined) { index = strings.length; strings.push(value); stringIndex.set(value, index); } return index; };
  const matrices = [];
  const matrixIndex = new Map();
  const mat = (m) => {
    const compactMatrix = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]].map((value) => round(value, 4)).concat([m[12], m[13], m[14]].map((value) => round(value, 1)));
    const key = compactMatrix.join(",");
    let index = matrixIndex.get(key);
    if (index === undefined) { index = matrices.length; matrices.push(compactMatrix); matrixIndex.set(key, index); }
    return index;
  };
  const bp = (key) => { const index = blueprintIndex.get(key); if (index === undefined) throw new Error(`Blueprint absent de l'export : ${key}`); return index; };
  const blueprints = blueprintKeys.map((key) => {
    const info = exportData.blueprints[key];
    const entry = { name: info.name };
    const category = categoryOf(info.name);
    if (category) entry.category = category;
    if (info.slots?.length) entry.slots = info.slots.map((slot) => [str(slot.name), mat(slot.m), slot.spawn ? bp(slot.spawn) : -1, (slot.children ?? []).map((child) => [bp(child.bp), mat(child.m)])]);
    const points = (info.points ?? []).map((point) => [pointCategory(point.kind, point.type), point]).filter(([category]) => category).map(([category, point]) => [category, mat(point.m), point.weight ?? 1]);
    if (points.length) entry.points = points;
    return entry;
  });
  const stateTable = () => {
    const list = [];
    const index = new Map();
    return {
      list,
      add(record) {
        const on = Object.entries(record.on ?? {}).map(([name, value]) => [str(name), value ? 1 : 0]).sort((a, b) => a[0] - b[0]);
        const variations = Object.entries(record.var ?? {}).map(([name, key]) => [str(name), bp(key)]).sort((a, b) => a[0] - b[0]);
        const state = [bp(record.bp), mat(record.m), on, variations];
        const key = JSON.stringify(state);
        let found = index.get(key);
        if (found === undefined) { found = list.length; list.push(state); index.set(key, found); }
        return found;
      },
    };
  };
  const tiles = stateTable();
  const quadrants = stateTable();
  const actors = [];
  const actorIndex = new Map();
  const actor = (record) => {
    const entry = [bp(record.bp), mat(record.m)];
    const key = entry.join(",");
    let index = actorIndex.get(key);
    if (index === undefined) { index = actors.length; actors.push(entry); actorIndex.set(key, index); }
    return index;
  };
  const seeds = exportData.seeds.map((seed) => {
    const record = { seed: seed.seed, t: seed.tiles.map((tile) => tiles.add(tile)), a: [...seed.basement, ...seed.gameplay].map(actor).sort((a, b) => a - b), g: 0 };
    if (seed.quadrants.length) record.q = seed.quadrants.map((quadrant) => quadrants.add(quadrant));
    return record;
  });
  const tileSize = exportData.tileSize[0];
  const margin = tileSize;
  const halfWidth = (exportData.width * tileSize) / 2 + margin;
  const halfHeight = (exportData.height * tileSize) / 2 + margin;
  return {
    schemaVersion: 1,
    mapId,
    build: exportData.build,
    generatedAt: new Date().toISOString(),
    resolution: RESOLUTION,
    bounds: { minX: -halfWidth, maxX: halfWidth, minY: -halfHeight, maxY: halfHeight },
    grid: { width: exportData.width, height: exportData.height, tileSize },
    atlas: { file: "atlas.png", width: 0, height: 0 },
    strings,
    matrices,
    blueprints,
    tiles: tiles.list,
    quadrants: quadrants.list,
    actors,
    seeds,
    summary: null,
    notice: "Plan schématique dessiné par l'outil à partir des collisions du jeu, coloré avec la teinte moyenne de chaque matériau (aucune texture ni modèle). Graines générées par l'implémentation de CUE4Parse : elles ne correspondent pas à une partie réelle.",
    hooks,
  };
}

/** Playability, completion and potential locations over every seed. */
export function summarize(plan, planModule, hooks) {
  const rules = planModule.defaultRules(hooks);
  const generators = {};
  let playableBefore = 0, playableAfter = 0;
  const potential = new Map();
  const coverage = [];
  const checkpoints = new Set([10, 25, 50, 100, 200, 300, 500, 750, 1000, 2000, 5000].filter((value) => value <= plan.seeds.length).concat([plan.seeds.length]));
  const key = (category, p) => `${category}:${Math.round(p[0] / 50)}:${Math.round(p[1] / 50)}:${Math.round(p[2] / 100)}`;
  plan.seeds.forEach((seed, index) => {
    const objects = planModule.seedObjects(plan, seed);
    const counts = planModule.countCategories(objects, plan);
    seed.g = counts.generator ?? 0;
    generators[seed.g] = (generators[seed.g] ?? 0) + 1;
    const before = planModule.playabilityIssues(counts, rules);
    if (!before.length) playableBefore += 1;
    const points = new Map();
    planModule.expandSeed(plan, seed, ({ blueprint, matrix }) => {
      for (const [category, pointMatrix] of plan.blueprints[blueprint]?.points ?? []) {
        const position = planModule.planPosition(planModule.multiply(planModule.matrix4(plan, pointMatrix), matrix));
        (points.get(category) ?? points.set(category, []).get(category)).push(position);
      }
    });
    if (seed.g < rules.generators) {
      const placed = objects.filter((object) => object.category === "generator").map((object) => object.position);
      const added = planModule.completeGenerators(placed, points.get("generator") ?? [], rules.generators);
      if (added.length) seed.add = added.map((p) => p.map((value) => Math.round(value)));
      counts.generator = seed.g + added.length;
    }
    const after = planModule.playabilityIssues(counts, rules);
    if (after.length) seed.issues = after; else playableAfter += 1;
    // Potential locations: declared points of the seed's Blueprints, and the objects themselves (lockers, windows,
    // exit gates… are not spawned from points).
    const seen = new Set();
    const occupied = new Set();
    for (const [category, list] of points) for (const p of list) {
      const k = key(category, p);
      if (!potential.has(k)) potential.set(k, { category, p: p.map((value) => Math.round(value)), occupied: 0 });
      seen.add(k);
    }
    for (const object of objects) {
      let k = key(object.category, object.position);
      if (!potential.has(k)) {
        // Object placed on a declared point (the actor's root differs from the point by up to ~1 m).
        const near = [...seen].find((candidate) => candidate.startsWith(`${object.category}:`) && Math.hypot(potential.get(candidate).p[0] - object.position[0], potential.get(candidate).p[1] - object.position[1]) < 120);
        if (near) k = near;
        else potential.set(k, { category: object.category, p: object.position.map((value) => Math.round(value)), occupied: 0 });
      }
      occupied.add(k);
    }
    for (const k of occupied) potential.get(k).occupied += 1;
    if (checkpoints.has(index + 1)) coverage.push([index + 1, potential.size]);
  });
  const byCategory = {};
  for (const entry of potential.values()) (byCategory[entry.category] ??= []).push({ p: entry.p, f: round(entry.occupied / plan.seeds.length, 4) });
  for (const list of Object.values(byCategory)) list.sort((a, b) => b.f - a.f || a.p[0] - b.p[0] || a.p[1] - b.p[1]);
  return { seeds: plan.seeds.length, playableBefore, playableAfter, generators, potential: byCategory, coverage, rules };
}

async function runExport({ map, seeds, out }) {
  const extractor = join(root, ".data", "dbd-extractor-bin", process.platform === "win32" ? "dbd-extractor.exe" : "dbd-extractor");
  const fmodelData = process.env.FMODEL_DATA_DIR ?? join(root, "maps", ".data");
  const mappings = join(root, ".data/mappings", "DBD-10.3.0_PTB.usmap");
  await mkdir(dirname(out), { recursive: true });
  await new Promise((resolvePromise, reject) => {
    const child = spawn(extractor, ["export-plan", "--fmodel-data", fmodelData, "--mappings", mappings, "--package", map.package, "--seeds", seeds, "--out", out], { stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr.on("data", (chunk) => { tail = (tail + chunk).slice(-4000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolvePromise() : reject(new Error(`export-plan ${map.id} : code ${code}\n${tail.split("\n").filter((line) => !/WRN\]|^\s+at /.test(line)).slice(-6).join("\n")}`))));
  });
}

export async function buildPlan({ map, seeds = "1-1000", skipExport = false, context, verbose = false }) {
  const started = performance.now();
  const trace = (step) => { if (verbose) console.error(`  ${map.id} · ${step} (${Math.round(performance.now() - started)} ms)`); };
  const exportFile = join(root, ".data/maps/plan", `${map.id}.export.json`);
  if (!skipExport || !existsSync(exportFile)) await runExport({ map, seeds, out: exportFile });
  const exportData = JSON.parse(await readFile(exportFile, "utf8"));
  const hooks = map.generationLimits?.hooks?.[0] >= 0 ? map.generationLimits.hooks : null;
  trace("export lu");
  const plan = compact(exportData, { mapId: map.id, hooks });
  delete plan.hooks;
  trace("plan compacté");
  const slopeCos = context.movement.walkableSlopeCos();
  const keys = Object.keys(exportData.blueprints);
  const terrainKeys = new Set();
  for (const seed of exportData.seeds) {
    for (const tile of seed.tiles) terrainKeys.add(tile.bp);
    for (const actor of [...seed.quadrants, ...seed.basement]) terrainKeys.add(actor.bp);
  }
  const tileKeys = new Set(exportData.seeds.flatMap((seed) => seed.tiles.map((tile) => tile.bp)));
  // Ground fallback on the tile's own cell. Skipped for border tiles (BP_TL_Bd_…: their cell extends past the
  // fence) and multi-cell tiles (32x32, 2x2, 1x2…); it only fills a cell less than half covered, so a tile
  // carrying its own ground is unchanged.
  const cell = Array.isArray(exportData.tileSize) ? exportData.tileSize[0] : exportData.tileSize;
  const singleCellInterior = (name) => !/_Bd_/i.test(name) && !/_(?!16x16_|1x1_)\d+x\d+_/i.test(name);
  const groundCell = (key) => (tileKeys.has(key) && singleCellInterior(exportData.blueprints[key]?.name ?? "") ? cell : 0);
  const sprites = keys.map((key) => {
    trace(`sprite ${exportData.blueprints[key]?.name ?? key}`);
    const info = exportData.blueprints[key];
    return rasterize(blueprintTriangles(info, exportData.meshes, context), slopeCos, terrainKeys.has(key), groundCell(key), blueprintColorTriangles(info, exportData, context.geometry));
  });
  trace(`sprites (${skippedHuge} triangle(s) de plus de 200 m ignorés)`);
  skippedHuge = 0;
  const { width, height, atlas, colors, places } = pack(sprites);
  const hasColors = sprites.some((sprite) => sprite?.colors);
  trace("atlas");
  for (const [index, [x, y]] of places) {
    const sprite = sprites[index];
    plan.blueprints[index].sprite = [x, y, sprite.width, sprite.height, round(sprite.originX, 2), round(sprite.originY, 2)];
  }
  plan.atlas = { file: "atlas.png", width, height, ...(hasColors ? { colors: "colors.png" } : {}) };
  if (!hasColors) plan.notice = plan.notice.replace(", coloré avec la teinte moyenne de chaque matériau", "");
  plan.summary = summarize(plan, context.plan, hooks);
  trace("résumé");
  const outDir = join(root, ".data/maps/web", map.id, "plan");
  await mkdir(outDir, { recursive: true });
  await sharp(atlas, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9, palette: false }).toFile(join(outDir, "atlas.png"));
  // Flat colours compress well as an indexed PNG (lossless up to 256 colours, near-lossless above).
  if (hasColors) await sharp(colors, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9, palette: true, quality: 100, dither: 0 }).toFile(join(outDir, "colors.png"));
  else await rm(join(outDir, "colors.png"), { force: true });
  await writeFile(join(outDir, "plan.json"), JSON.stringify(plan));
  const seconds = (performance.now() - started) / 1000;
  return { mapId: map.id, seeds: plan.seeds.length, blueprints: plan.blueprints.length, sprites: places.size, atlas: `${width}×${height}`, summary: { playableBefore: plan.summary.playableBefore, playableAfter: plan.summary.playableAfter, generators: plan.summary.generators, coverage: plan.summary.coverage }, seconds: Math.round(seconds) };
}

async function loadContext() {
  const { geometry, profiles, movement, plan } = await engine();
  const configDir = join(root, ".data/maps/collision/config");
  const iniFiles = [join(configDir, "Engine/Config/BaseEngine.ini"), join(configDir, "DeadByDaylight/Config/DefaultEngine.ini")];
  const config = profiles.parseCollisionConfig(await Promise.all(iniFiles.map((file) => readFile(file, "utf8"))));
  return { geometry, profiles, movement, plan, config };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(await readFile(join(root, "src/data/generated/maps-manifest.json"), "utf8"));
  const wanted = args.all ? manifest.maps.filter((map) => map.package) : String(args.maps ?? "").split(",").filter(Boolean).map((id) => manifest.maps.find((map) => map.id === id) ?? (() => { throw new Error(`Map inconnue : ${id}`); })());
  if (!wanted.length) { console.error("usage: node scripts/maps/build-plan.mjs --maps <id,…> | --all [--seeds 1-1000] [--skip-export] [--jobs 4]"); process.exit(2); }
  const context = await loadContext();
  const jobs = Math.max(1, Number(args.jobs ?? 1));
  const queue = [...wanted];
  const results = [];
  const failures = [];
  // Exports run in parallel (separate extractor processes); the build of each plan runs here once its export is done.
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let map = queue.shift(); map; map = queue.shift()) {
      try {
        const result = await buildPlan({ map, seeds: String(args.seeds ?? "1-1000"), skipExport: Boolean(args["skip-export"]), context, verbose: Boolean(args.verbose) });
        results.push(result);
        console.error(`${result.mapId} : ${result.seeds} graines, ${result.sprites}/${result.blueprints} sprites, atlas ${result.atlas}, jouables ${result.summary.playableBefore} → ${result.summary.playableAfter}, ${result.seconds} s`);
      } catch (error) {
        failures.push({ mapId: map.id, error: error.message });
        console.error(`${map.id} : échec — ${error.message}`);
      }
    }
  }));
  await mkdir(join(root, ".data/maps/reports"), { recursive: true });
  await writeFile(join(root, ".data/maps/reports", "plan-build.json"), JSON.stringify({ generatedAt: new Date().toISOString(), results, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
