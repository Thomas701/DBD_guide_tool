#!/usr/bin/env node
/**
 * Converts one exported map variant (USD world written by `dbd-extractor export-map`) into web assets:
 *
 *   <out>/<mapId>/seed-<n>/geometry.glb    unique meshes once (welded, meshopt-compressed), no transforms
 *   <out>/<mapId>/seed-<n>/instances.bin   per instance: renderable index, object index, 4×4 matrix (Float32)
 *   <out>/<mapId>/seed-<n>/scene.json      materials, renderables, interactive objects, levels, statistics
 *   <out>/_textures/<hash>-<size>.webp     textures shared by every map (content-addressed, cached)
 *
 *   node scripts/maps/build-map.mjs --map Ind_CoalTower --seed 1 --world <file.usda> [--out .data/maps/web] [--sizes 512,1024]
 *
 * Geometry stays in exporter units (centimetres, Z up); the viewer converts the whole scene once.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { meshopt, reorder, simplifyPrimitive, unpartition, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { CATEGORIES, buildObjects, classifyInstance, isRenderable, mergeCoincidentObjects, renderLayer } from "./lib/classify.mjs";
import { BlueprintLibrary, potentialSpawnPoints } from "./lib/spawn-points.mjs";
import { detectLevels, levelOf, variantStats } from "./lib/stats.mjs";
import { expandInstancers, readUsdaWorld } from "./lib/usda-scene.mjs";
import { readUsdaMaterial, readUsdaMesh } from "./lib/usda-mesh.mjs";

export const SCENE_SCHEMA_VERSION = 1;
const LAYERS = ["terrain", "structure", "prop", "interactive", "foliage"];
/** Meshes above this triangle count get a simplified level of detail (≈ LOD_RATIO of the triangles). */
const LOD_MIN_TRIANGLES = 1000;
const LOD_RATIO = 0.25;
const LOD_ERROR = 0.02;
/** JSON exports of the tile Blueprints and of the actors they nest (scripts/maps/export-tile-blueprints.mjs). */
const DEFAULT_BLUEPRINT_DIRS = [".data/maps/raw/_tiles", ".data/maps/raw/_actors"].map((directory) => resolve(fileURLToPath(new URL("../..", import.meta.url)), directory));

export async function buildMap({ mapId, seed, world: worldFile, out, sizes = [512, 1024], meta = {}, blueprints = DEFAULT_BLUEPRINT_DIRS, log = console.error }) {
  const started = Date.now();
  const target = join(out, mapId, `seed-${seed}`);
  const textureDir = join(out, "_textures");
  await mkdir(target, { recursive: true });
  await mkdir(textureDir, { recursive: true });

  const world = await readUsdaWorld(worldFile);
  const all = expandInstancers(world);
  const objects = mergeCoincidentObjects(buildObjects(all));
  const objectIndex = new Map(objects.map((object, index) => [object.path, index]));
  const objectOf = (instance) => {
    const classification = classifyInstance(instance);
    if (!classification) return -1;
    const index = objectIndex.get(classification.objectPath);
    if (index !== undefined) return index;
    // Merged duplicates point to their surviving twin.
    const twin = objects.findIndex((object) => object.duplicates?.includes(classification.objectPath));
    return twin;
  };

  // ── Geometry ───────────────────────────────────────────────────────────────────────────────
  const renderInstances = all.filter(isRenderable);
  const assetFiles = new Map();
  for (const instance of renderInstances) if (!assetFiles.has(instance.asset)) assetFiles.set(instance.asset, instance.file);
  const meshes = new Map();
  const failures = [];
  for (const [asset, file] of assetFiles) {
    try {
      const mesh = await readUsdaMesh(file);
      // Empty meshes (no vertex or no triangle) cannot be encoded: they are reported and not rendered.
      if (!mesh.positions.length || !mesh.sections.some((section) => section.indices.length)) failures.push({ asset, error: "empty mesh" });
      else meshes.set(asset, mesh);
    } catch (error) {
      failures.push({ asset, error: error.message });
    }
  }

  const document = new Document();
  const buffer = document.createBuffer();
  const gltfScene = document.createScene("assets");
  const assets = [];
  const assetIndex = new Map();
  const lodPrimitives = [];
  const createMesh = (name, mesh, collect) => {
    // Each level gets its own accessors so that simplifying LOD1 never alters LOD0.
    const positions = document.createAccessor().setType("VEC3").setArray(mesh.positions.slice()).setBuffer(buffer);
    const normals = mesh.normals ? document.createAccessor().setType("VEC3").setArray(mesh.normals.slice()).setBuffer(buffer) : null;
    const uvs = mesh.uvs ? document.createAccessor().setType("VEC2").setArray(mesh.uvs.slice()).setBuffer(buffer) : null;
    const gltfMesh = document.createMesh(name);
    for (const section of mesh.sections) {
      if (!section.indices.length) continue;
      const primitive = document.createPrimitive().setAttribute("POSITION", positions).setIndices(document.createAccessor().setType("SCALAR").setArray(section.indices.slice()).setBuffer(buffer));
      if (normals) primitive.setAttribute("NORMAL", normals);
      if (uvs) primitive.setAttribute("TEXCOORD_0", uvs);
      gltfMesh.addPrimitive(primitive);
      collect?.push(primitive);
    }
    gltfScene.addChild(document.createNode(name).setMesh(gltfMesh));
  };
  for (const [asset, mesh] of meshes) {
    const index = assets.length;
    createMesh(String(index), mesh, null);
    const hasLod = mesh.triangles >= LOD_MIN_TRIANGLES;
    if (hasLod) createMesh(`${index}_lod1`, mesh, lodPrimitives);
    assetIndex.set(asset, index);
    assets.push({ id: asset, name: asset.split("/").pop(), triangles: mesh.triangles, lod: hasLod, sections: mesh.sections.filter((section) => section.indices.length).map((section) => section.name), bounds: boundsOf(mesh.positions) });
  }
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  document.createExtension(KHRMeshQuantization).setRequired(true);
  await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  await document.transform(weld());
  for (const primitive of lodPrimitives) simplifyPrimitive(primitive, { simplifier: MeshoptSimplifier, ratio: LOD_RATIO, error: LOD_ERROR });
  await document.transform(reorder({ encoder: MeshoptEncoder }), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  // Triangle counts of the simplified levels, read back from the document.
  for (const node of gltfScene.listChildren()) {
    const match = /^(\d+)_lod1$/.exec(node.getName());
    if (match) assets[Number(match[1])].lodTriangles = node.getMesh().listPrimitives().reduce((sum, primitive) => sum + (primitive.getIndices()?.getCount() ?? 0) / 3, 0);
  }
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
  try {
    await io.write(join(target, "geometry.glb"), document);
  } catch (error) {
    // meshoptimizer rejects some vertex layouts (assertion in encodeVertexBuffer): the quantized geometry is then
    // written without EXT_meshopt_compression (larger file, same content) and the incident is reported.
    failures.push({ asset: "geometry.glb", error: `meshopt compression failed (${error.message}); written without it` });
    for (const extension of document.getRoot().listExtensionsUsed()) if (extension.extensionName === EXTMeshoptCompression.EXTENSION_NAME) extension.dispose();
    await document.transform(unpartition());
    await io.write(join(target, "geometry.glb"), document);
  }

  // ── Materials & textures ───────────────────────────────────────────────────────────────────
  const materials = [];
  const materialIndex = new Map();
  const textureCache = new Map();
  async function texture(file) {
    if (!file) return null;
    if (textureCache.has(file)) return textureCache.get(file);
    let id = null;
    if (existsSync(file)) {
      const source = await readFile(file);
      id = createHash("sha1").update(source).digest("hex").slice(0, 16);
      // A texture that cannot be decoded (unsupported format, decoder out of memory) is reported and left out:
      // the material keeps its other maps and its base colour instead of failing the whole map.
      try {
        for (const size of sizes) {
          const output = join(textureDir, `${id}-${size}.webp`);
          if (!existsSync(output)) await sharp(source, { limitInputPixels: false, sequentialRead: true }).resize({ width: size, height: size, fit: "inside", withoutEnlargement: true }).webp({ quality: 82, alphaQuality: 90, effort: 4 }).toFile(output);
        }
      } catch (error) {
        failures.push({ asset: file, error: `texture conversion failed (${error.message})` });
        id = null;
      }
    } else failures.push({ asset: file, error: "missing texture" });
    textureCache.set(file, id);
    return id;
  }
  async function material(file) {
    const key = file ?? "(none)";
    if (materialIndex.has(key)) return materialIndex.get(key);
    let entry = { name: "default", color: [0.6, 0.6, 0.6] };
    if (file && existsSync(file)) {
      const data = await readUsdaMaterial(file);
      entry = {
        name: data.name,
        baseColor: await texture(data.baseColor),
        normal: await texture(data.normal),
        orm: await texture(data.orm),
        emissive: await texture(data.emissive),
        alphaTest: data.opacity && data.alphaTest ? data.alphaTest : null,
        transparent: Boolean(data.opacity && !data.alphaTest),
        color: data.color,
        emissiveColor: data.emissiveColor,
      };
    } else if (file) failures.push({ asset: file, error: "missing material" });
    materialIndex.set(key, materials.length);
    materials.push(entry);
    return materials.length - 1;
  }

  // ── Renderables (asset + material per section + layer) and instances ───────────────────────
  const renderables = [];
  const renderableIndex = new Map();
  const records = [];
  for (const instance of renderInstances) {
    const index = assetIndex.get(instance.asset);
    if (index === undefined) continue;
    const mesh = meshes.get(instance.asset);
    const sectionMaterials = [];
    for (const section of mesh.sections) {
      if (!section.indices.length) continue;
      sectionMaterials.push(await material(instance.materials?.[section.name] ?? section.material));
    }
    const object = objectOf(instance);
    const layer = renderLayer(instance, object >= 0 ? objects[object].category : null);
    const key = `${index}|${sectionMaterials.join(",")}|${layer}`;
    let renderable = renderableIndex.get(key);
    if (renderable === undefined) {
      renderable = renderables.length;
      renderableIndex.set(key, renderable);
      renderables.push({ asset: index, materials: sectionMaterials, layer: LAYERS.indexOf(layer) });
    }
    records.push(renderable, object, ...instance.matrix);
  }
  const instanceBytes = Buffer.from(Float32Array.from(records).buffer);
  await writeFile(join(target, "instances.bin"), instanceBytes);

  // ── Levels, statistics, objects ────────────────────────────────────────────────────────────
  const basementZ = renderInstances.filter((instance) => objectOf(instance) >= 0 && objects[objectOf(instance)].category === "basement").map((instance) => {
    const bounds = assets[assetIndex.get(instance.asset)]?.bounds;
    return bounds ? [instance.matrix[14] + bounds.min[2], instance.matrix[14] + bounds.max[2]] : [instance.matrix[14], instance.matrix[14]];
  });
  // The basement blueprint also contains its access stairs up to the ground: its ceiling is bounded by the
  // ground reference (median height of the other interactive objects) minus one storey margin.
  const groundZ = median(objects.filter((object) => object.category !== "basement").map((object) => object.position[2]));
  const basementRange = basementZ.length ? [Math.min(...basementZ.map((value) => value[0])), Math.min(Math.max(...basementZ.map((value) => value[1])), (groundZ ?? 0) - 150)] : null;
  const levels = detectLevels(objects, { basementRange });
  for (const object of objects) object.level = object.category === "basement" ? "basement" : levelOf(object.position[2], levels);
  const stats = variantStats({ tiles: world.tiles, objects, levels });
  // Potential spawn points (tile Blueprints): every candidate location, linked to the object present there.
  let potential = [];
  const blueprintDirs = blueprints.filter((directory) => existsSync(directory));
  if (blueprintDirs.length) {
    const library = await BlueprintLibrary.fromDirectory(...blueprintDirs);
    const folder = worldFile.replaceAll("\\", "/").split("/").at(-2) ?? null;
    const result = await potentialSpawnPoints(library, world.tiles, objects, { folder });
    potential = result.points.map((point) => ({ ...point, level: point.category === "basement" ? "basement" : levelOf(point.position[2], levels) }));
    for (const blueprint of result.missingBlueprints) failures.push({ asset: blueprint, error: "tile blueprint not exported (potential spawn points unknown)" });
    const linked = new Set(potential.map((point) => point.realized).filter((index) => index !== null));
    stats.potential = {
      counts: countBy(potential, (point) => point.category),
      unused: countBy(potential.filter((point) => point.realized === null), (point) => point.category),
      linkedObjects: linked.size,
      totalObjects: objects.length,
    };
  } else stats.potential = null;
  stats.coverage = roofCoverage(objects, renderInstances.filter((instance) => renderLayer(instance, null) === "structure"), (instance) => assets[assetIndex.get(instance.asset)]?.bounds);
  const triangles = records.length ? renderInstances.reduce((sum, instance) => sum + (meshes.get(instance.asset)?.triangles ?? 0), 0) : 0;

  const geometrySize = (await stat(join(target, "geometry.glb"))).size;
  const scene = {
    schemaVersion: SCENE_SCHEMA_VERSION,
    mapId,
    seed,
    generatedAt: new Date().toISOString(),
    source: { world: worldFile.replaceAll("\\", "/").split("/DeadByDaylight/").pop(), ...meta },
    units: { length: "cm", up: "Z" },
    layers: LAYERS,
    categories: CATEGORIES.map(({ id, label, color }) => ({ id, label, color })),
    files: { geometry: "geometry.glb", instances: "instances.bin", instanceStride: 18, textures: "../../_textures/{id}-{size}.webp", textureSizes: sizes },
    sizes: { geometry: geometrySize, instances: instanceBytes.length },
    counts: { instances: records.length / 18, assets: assets.length, materials: materials.length, renderables: renderables.length, triangles },
    grid: stats.grid,
    gridBounds: gridBoundsOf(world.tiles),
    levels,
    stats,
    materials,
    assets,
    renderables,
    objects: objects.map(({ id, category, actorClass, path, tile, position, yaw, level, assets: objectAssets, duplicates }) => ({ id, category, actorClass, tile, level, position: position.map((value) => Math.round(value)), yaw, assets: objectAssets, path: path.split("/").slice(-3).join("/"), ...(duplicates ? { mergedDuplicates: duplicates.length } : {}) })),
    potential,
    lights: world.lights.length,
    failures,
  };
  await writeFile(join(target, "scene.json"), `${JSON.stringify(scene)}\n`);
  log(`${mapId} seed ${seed}: ${scene.counts.instances} instances, ${assets.length} meshes, ${materials.length} materials, ${triangles.toLocaleString("en")} triangles, ${(geometrySize / 1e6).toFixed(1)} MB geometry, ${failures.length} failures, ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return scene;
}

/**
 * Share of interactive objects with structure geometry above them (between 2 m and 12 m higher), from the
 * world-space bounding boxes of structure instances. Used to tell interior maps from exterior ones.
 */
function roofCoverage(objects, structures, boundsOf) {
  const boxes = [];
  for (const instance of structures) {
    const bounds = boundsOf(instance);
    if (!bounds) continue;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const m = instance.matrix;
    for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]]) {
      const world = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
      for (let axis = 0; axis < 3; axis += 1) { min[axis] = Math.min(min[axis], world[axis]); max[axis] = Math.max(max[axis], world[axis]); }
    }
    // Ignore huge or flat pieces (terrain-like slabs) that would cover everything.
    if (max[0] - min[0] > 6000 || max[1] - min[1] > 6000) continue;
    boxes.push({ min, max });
  }
  const covered = objects.filter((object) => {
    const [x, y, z] = object.position;
    return boxes.some((box) => x >= box.min[0] && x <= box.max[0] && y >= box.min[1] && y <= box.max[1] && box.max[2] > z + 200 && box.min[2] < z + 1200 && box.min[2] > z + 150);
  }).length;
  return { coveredObjects: covered, totalObjects: objects.length, ratio: objects.length ? Math.round((covered / objects.length) * 100) / 100 : null };
}

function countBy(items, key) {
  const counts = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function boundsOf(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min: min.map(Math.round), max: max.map(Math.round) };
}

function gridBoundsOf(tiles) {
  if (!tiles.length) return null;
  const xs = tiles.map((tile) => tile.matrix[12]);
  const ys = tiles.map((tile) => tile.matrix[13]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"))) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.map || !args.world) {
    console.error("usage: build-map.mjs --map <id> --seed <n> --world <file.usda> [--out .data/maps/web] [--sizes 512,1024]");
    process.exit(2);
  }
  await buildMap({
    mapId: args.map,
    seed: Number(args.seed ?? 1),
    world: resolve(args.world),
    out: resolve(args.out ?? ".data/maps/web"),
    sizes: String(args.sizes ?? "512,1024").split(",").map(Number),
    meta: args["build-key"] ? { buildKey: String(args["build-key"]) } : {},
  });
}
