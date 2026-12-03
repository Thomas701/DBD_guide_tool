/**
 * Streaming reader for the USDA "world" files written by CUE4Parse's WorldExporter (FModel's USD export).
 *
 * The dialect is regular: every prim is `def <Type> "<name>"` with an optional metadata block holding
 * `prepend references = @file@`, transforms are always translate / orient (w, x, y, z) / scale, and
 * foliage uses PointInstancer arrays. Only placement data is read here; mesh geometry lives in the
 * referenced per-asset files (see usda-mesh.mjs).
 *
 * Coordinates are returned unchanged (centimetres, Z up, as written by the exporter).
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";

/** Column-major 4×4 matrices (same layout as three.js Matrix4.elements). */
export function composeMatrix([tx, ty, tz], [qw, qx, qy, qz], [sx, sy, sz]) {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2, yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

export function multiplyMatrices(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

/** "…/DeadByDaylight/Content/Meshes/X.usda" → "/Game/Meshes/X" (stable id independent of the export folder). */
export function gameAssetPath(file) {
  const normalized = file.replaceAll("\\", "/").replace(/\.usda$/i, "");
  const game = normalized.lastIndexOf("/DeadByDaylight/Content/");
  if (game >= 0) return `/Game/${normalized.slice(game + "/DeadByDaylight/Content/".length)}`;
  const engine = normalized.lastIndexOf("/Engine/Content/");
  if (engine >= 0) return `/Engine/${normalized.slice(engine + "/Engine/Content/".length)}`;
  const plugin = /\/Plugins\/(.+?)\/Content\/(.+)$/.exec(normalized);
  return plugin ? `/${plugin[1].split("/").pop()}/${plugin[2]}` : normalized;
}

export const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

const DEF = /^\s*(def|over)\s+(\w+)\s+"([^"]+)"\s*(\()?\s*$/;
const REFERENCE = /references\s*=\s*@([^@]+)@/;
const VECTOR = /\(([^()]*)\)/g;

function parseTuple(text) {
  return text.split(",").map(Number);
}

function parseTupleArray(text) {
  const values = [];
  for (const match of text.matchAll(VECTOR)) values.push(parseTuple(match[1]));
  return values;
}

/**
 * Reads a world file and returns every placed asset with its world matrix and prim path.
 * @returns {Promise<{ instances: object[], instancers: object[], lights: object[], prims: number }>}
 */
export async function readUsdaWorld(file) {
  const base = dirname(file);
  const stack = [];
  const instances = [];
  const instancers = [];
  const lights = [];
  const tiles = [];
  const materials = new Map();
  let pending = null;
  let prims = 0;
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });

  const world = () => {
    for (let index = stack.length - 1; index >= 0; index -= 1) if (stack[index].world) return stack[index].world;
    return IDENTITY;
  };

  for await (const line of lines) {
    const definition = DEF.exec(line);
    if (definition) {
      pending = { specifier: definition[1], type: definition[2], name: definition[3], reference: null };
      prims += 1;
      continue;
    }
    if (pending) {
      const reference = REFERENCE.exec(line);
      if (reference) {
        pending.reference = resolve(base, reference[1]);
        continue;
      }
      if (/^\s*\)\s*$/.test(line)) continue;
      if (/^\s*\{\s*$/.test(line)) {
        const parent = stack.at(-1);
        stack.push({ ...pending, path: parent ? `${parent.path}/${pending.name}` : `/${pending.name}`, local: null, world: null, attributes: {} });
        pending = null;
        continue;
      }
    }
    const current = stack.at(-1);
    if (!current) continue;
    if (/^\s*\}\s*$/.test(line)) {
      finishPrim(stack.pop());
      continue;
    }
    const relation = /^\s*rel\s+([\w:]+)\s*=\s*(.*)$/.exec(line);
    if (relation) {
      const targets = [...relation[2].matchAll(/<([^>]+)>/g)].map((match) => match[1]);
      if (relation[1] === "prototypes") current.attributes.prototypes = targets;
      else if (relation[1] === "material:binding") current.attributes.binding = targets[0];
      continue;
    }
    const attribute = /^\s*(?:uniform\s+)?(?:custom\s+)?[\w[\]]+\s+([\w:]+)\s*=\s*(.*)$/.exec(line);
    if (!attribute) continue;
    const [, key, value] = attribute;
    if (key.startsWith("xformOp:")) {
      current.attributes[key] = parseTuple(value.slice(value.indexOf("(") + 1, value.lastIndexOf(")")));
      if (current.attributes["xformOp:translate"] && current.attributes["xformOp:orient"] && current.attributes["xformOp:scale"] && !current.world) {
        current.local = composeMatrix(current.attributes["xformOp:translate"], current.attributes["xformOp:orient"], current.attributes["xformOp:scale"]);
        const parentWorld = (() => {
          for (let index = stack.length - 2; index >= 0; index -= 1) if (stack[index].world) return stack[index].world;
          return IDENTITY;
        })();
        current.world = multiplyMatrices(parentWorld, current.local);
      }
    } else if (current.type === "PointInstancer" && ["protoIndices", "positions", "orientations", "scales"].includes(key)) {
      current.attributes[key] = key === "protoIndices" ? JSON.parse(value) : parseTupleArray(value);
    } else if (/Light$/.test(current.type) && /^inputs:(intensity|color|radius|width|height|angle)$/.test(key)) {
      current.attributes[key] = value.startsWith("(") ? parseTuple(value.slice(1, -1)) : Number(value);
    }
  }

  function finishPrim(prim) {
    // Tile placements ("/<Map>/Tile_X_Y_<TileBlueprint>_C/Placement") give the procedural grid.
    const tile = prim.name === "Placement" && prim.world ? /^\/[^/]+\/Tile_(\d+)_(\d+)_(BP_TL_[^/]+?)_C\/Placement$/.exec(prim.path) : null;
    if (tile) tiles.push({ x: Number(tile[1]), y: Number(tile[2]), blueprint: tile[3], matrix: prim.world });
    if (prim.type === "Material") {
      if (prim.reference) materials.set(prim.path, prim.reference);
      return;
    }
    if (prim.specifier === "over" && prim.type === "GeomSubset") {
      // Per-component material override of one mesh section ("Section_<n>").
      const owner = stack.at(-1);
      if (owner && prim.attributes.binding) (owner.overrides ??= {})[prim.name] = prim.attributes.binding;
      return;
    }
    const matrix = prim.world ?? world();
    if (prim.type === "PointInstancer") {
      instancers.push({ path: prim.path, matrix, prototypes: prim.attributes.prototypes ?? [], protoIndices: prim.attributes.protoIndices ?? [],
        positions: prim.attributes.positions ?? [], orientations: prim.attributes.orientations ?? [], scales: prim.attributes.scales ?? [] });
      return;
    }
    if (/Light$/.test(prim.type)) {
      lights.push({ path: prim.path, type: prim.type, matrix, ...prim.attributes });
      return;
    }
    if (!prim.reference || !["Mesh", "SkelRoot"].includes(prim.type)) return;
    instances.push({ path: prim.path, type: prim.type, asset: gameAssetPath(prim.reference), file: prim.reference, matrix, ...(prim.overrides ? { overrides: prim.overrides } : {}) });
  }

  // Resolve material override bindings (prim paths) to material asset files.
  for (const instance of instances) {
    if (!instance.overrides) continue;
    instance.materials = Object.fromEntries(Object.entries(instance.overrides).map(([section, binding]) => [section, materials.get(binding) ?? null]));
    delete instance.overrides;
  }
  return { instances, instancers, lights, tiles, prims };
}

/**
 * Expands PointInstancers: each point becomes a regular instance of its prototype asset.
 * Prototype prims are children of the instancer and therefore also appear in `instances`; they are removed.
 */
export function expandInstancers(world) {
  const prototypePaths = new Set(world.instancers.flatMap((instancer) => instancer.prototypes));
  const byPath = new Map(world.instances.map((instance) => [instance.path, instance]));
  const expanded = world.instances.filter((instance) => !prototypePaths.has(instance.path));
  for (const instancer of world.instancers) {
    instancer.positions.forEach((position, index) => {
      const prototype = byPath.get(instancer.prototypes[instancer.protoIndices[index] ?? 0]);
      if (!prototype) return;
      const local = composeMatrix(position, instancer.orientations[index] ?? [1, 0, 0, 0], instancer.scales[index] ?? [1, 1, 1]);
      expanded.push({ path: `${instancer.path}[${index}]`, type: prototype.type, asset: prototype.asset, file: prototype.file, matrix: multiplyMatrices(instancer.matrix, local), instanced: true });
    });
  }
  return expanded;
}
