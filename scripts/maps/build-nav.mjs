/**
 * Navigation data of one generated variant, from the game's collision data (`dbd-extractor export-collision`).
 *
 *   node scripts/maps/build-nav.mjs --map Ind_CoalTower --seed 1
 *       [--collision .data/maps/collision/Ind_CoalTower.seed-1.json] [--raw .data/maps/raw/01-Industrial]
 *       [--out .data/maps/web] [--config .data/maps/collision/config]
 *
 * Requires the engine compiled by `npm run build:data` (dist/src/services/map-analysis).
 *
 * Output next to scene.json:
 *   nav.bin   gzip of the binary layers (survivor, killer): open spans of every column (see nav-format.ts)
 *   nav.json  rules applied, dynamic objects (pallets, breakable walls, exit gates) with the nodes they block in each
 *             state, interaction links (windows, pallets, walls), object anchors, statistics and warnings.
 *
 * Dynamic objects are left out of the base layers: their state (pallet up / dropped / destroyed…) belongs to the
 * user's scenario and is applied at run time by blocking nodes and adding links, without rebuilding the grid.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { actorClasses, classifyInstance } from "./lib/classify.mjs";
import { readUsdaMesh } from "./lib/usda-mesh.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE = join(root, "dist/src/services/map-analysis");
export const NAV_SCHEMA_VERSION = 1;
export const CELL_SIZE = 20;
const GATE_MARGIN = 800;
/** Exit gate actor (lever, doors, barrier); "BP_TL_…" are tiles. */
const GATE_CLASS = /^BP_(?!TL_)\w*Escape(?!Blocker)\w*_C$/;

async function engine() {
  if (!existsSync(join(ENGINE, "navmesh.js"))) throw new Error("Moteur de navigation non compilé : lancez `npm run build:data`.");
  const load = (name) => import(pathToFileURL(join(ENGINE, name)).href);
  const [geometry, profilesModule, heightfield, graphModule, format, navmesh, visibility] = await Promise.all([
    load("collision-geometry.js"), load("collision-profiles.js"), load("heightfield.js"), load("nav-graph.js"), load("nav-format.js"), load("navmesh.js"), load("visibility.js"),
  ]);
  const movement = await load("profiles.js");
  return { geometry, profilesModule, heightfield, graphModule, format, navmesh, movement, visibility };
}

const ROLES = [
  { id: "survivor", pawn: "SurvivorPawn" },
  { id: "killer", pawn: "KillerPawn" },
];

/** Skeletal meshes of these gameplay objects are solid in the game; their native collision default is not readable. */
const SOLID_GAMEPLAY = new Set(["generator", "locker", "chest", "hook", "totem", "exitGate"]);

/** Game path of a mesh ("/Game/Meshes/A/B.B") → exported USDA file in the raw folder. */
function meshFile(rawDir, meshPath) {
  const objectPath = meshPath.replace(/\.[^./]+$/, "");
  const relative = objectPath.startsWith("/Game/") ? `DeadByDaylight/Content/${objectPath.slice(6)}` : objectPath.startsWith("/Engine/") ? `Engine/Content/${objectPath.slice(8)}` : null;
  return relative ? join(rawDir, `${relative}.usda`) : null;
}

/**
 * Collision shapes of a component as { positions, indices, matrix } in the Unreal frame (positions local, matrix to world).
 */
async function componentShapes(component, meshes, rawDir, geometry, renderCache, warnings) {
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
    let render = renderCache.get(component.mesh);
    if (render === undefined) {
      render = null;
      const file = meshFile(rawDir, component.mesh);
      if (file && existsSync(file)) {
        const read = await readUsdaMesh(file);
        // The USD export mirrors Y (MIRROR_MESH): back to the Unreal frame before applying Unreal matrices.
        const positions = Float64Array.from(read.positions, (value, index) => (index % 3 === 1 ? -value : value));
        // Concatenated without spreading (very large complex collision meshes exceed the call stack).
        const total = read.sections.reduce((sum, section) => sum + section.indices.length, 0);
        const indices = new Uint32Array(total);
        let offset = 0;
        for (const section of read.sections) { indices.set(section.indices, offset); offset += section.indices.length; }
        render = { positions, indices };
      } else {
        warnings.add(`Maillage de collision complexe introuvable : ${component.mesh}`);
      }
      renderCache.set(component.mesh, render);
    }
    if (render) for (const world of worlds) shapes.push({ ...render, matrix: world });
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

/** World-space (scene frame) vertices of shapes. */
function sceneVertices(shapes, geometry) {
  const points = [];
  for (const shape of shapes) {
    for (let index = 0; index < shape.positions.length; index += 3) {
      points.push(geometry.toScene(geometry.transformPoint(shape.matrix, shape.positions[index], shape.positions[index + 1], shape.positions[index + 2])));
    }
  }
  return points;
}

/** Convex hull (XY) of points, counter-clockwise (monotone chain). */
export function convexHull2d(points) {
  const sorted = [...points].map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (const point of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Distance from (x, y) to a convex polygon (0 inside). */
export function distanceToPolygon(polygon, x, y) {
  if (polygon.length === 1) return Math.hypot(x - polygon[0][0], y - polygon[0][1]);
  let inside = polygon.length >= 3;
  let best = Infinity;
  for (let index = 0; index < polygon.length; index += 1) {
    const [ax, ay] = polygon[index];
    const [bx, by] = polygon[(index + 1) % polygon.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) inside = false;
    const length = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))));
  }
  return inside ? 0 : best;
}

/** Nodes of `graph` whose capsule would overlap the given solid (XY hull + Z range). */
function footprintNodes(graph, hull, zMin, zMax, graphModule) {
  const { spec, agent } = graph;
  const result = [];
  if (!hull.length) return result;
  const xs = hull.map((point) => point[0]);
  const ys = hull.map((point) => point[1]);
  const x0 = Math.max(0, Math.floor((Math.min(...xs) - agent.radius - spec.originX) / spec.cellSize));
  const x1 = Math.min(spec.width - 1, Math.floor((Math.max(...xs) + agent.radius - spec.originX) / spec.cellSize));
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - agent.radius - spec.originY) / spec.cellSize));
  const y1 = Math.min(spec.height - 1, Math.floor((Math.max(...ys) + agent.radius - spec.originY) / spec.cellSize));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const column = y * spec.width + x;
      for (let node = graph.spans.columnStart[column]; node < graph.spans.columnStart[column + 1]; node += 1) {
        const floor = graph.spans.floor[node];
        if (floor > zMax || floor + agent.height < zMin) continue;
        if (distanceToPolygon(hull, graphModule.nodeX(graph, node), graphModule.nodeY(graph, node)) < agent.radius) result.push(node);
      }
    }
  }
  return result;
}

/**
 * Crossing of a thin blocker (window frame blocker, dropped pallet, breakable wall): the crossing axis is the
 * horizontal axis of the blocker's smallest extent; the two endpoints are the nearest usable nodes one capsule
 * radius beyond each face.
 */
function crossing(points, graph, graphModule, margin = 15) {
  if (points.length < 2) return null;
  const hull = convexHull2d(points);
  // Principal axes of the footprint: try the hull edge directions, keep the one giving the smallest width.
  let best = null;
  for (let index = 0; index < hull.length; index += 1) {
    const [ax, ay] = hull[index];
    const [bx, by] = hull[(index + 1) % hull.length];
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1e-6) continue;
    const ux = (bx - ax) / length;
    const uy = (by - ay) / length;
    const nx = -uy;
    const ny = ux;
    let minN = Infinity, maxN = -Infinity, minU = Infinity, maxU = -Infinity;
    for (const [px, py] of hull) {
      const n = px * nx + py * ny;
      const u = px * ux + py * uy;
      minN = Math.min(minN, n); maxN = Math.max(maxN, n); minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    }
    const width = maxN - minN;
    if (!best || width < best.width) best = { width, nx, ny, ux, uy, centreN: (minN + maxN) / 2, centreU: (minU + maxU) / 2, length: maxU - minU };
  }
  if (!best) return null;
  const cx = best.centreN * best.nx + best.centreU * best.ux;
  const cy = best.centreN * best.ny + best.centreU * best.uy;
  const zMin = Math.min(...points.map((point) => point[2]));
  const reach = best.width / 2 + graph.agent.radius + margin;
  const ends = [-1, 1].map((sign) => graphModule.nearestWalkable(graph, cx + sign * best.nx * reach, cy + sign * best.ny * reach, zMin, 90));
  if (ends[0] === -1 || ends[1] === -1 || ends[0] === ends[1]) return null;
  return { from: ends[0], to: ends[1], centre: [Math.round(cx), Math.round(cy), Math.round(zMin)], axis: [best.nx, best.ny], width: best.width, length: best.length };
}

export async function buildNav({ mapId, seed, collisionFile, rawDir, webRoot, configDir, navKey = null }) {
  const started = performance.now();
  const { geometry, profilesModule, heightfield, graphModule, format, navmesh, movement, visibility } = await engine();
  const variantDir = join(webRoot, mapId, `seed-${seed}`);
  const scene = JSON.parse(await readFile(join(variantDir, "scene.json"), "utf8"));
  const collision = JSON.parse(await readFile(collisionFile, "utf8"));
  const iniFiles = [join(configDir, "Engine/Config/BaseEngine.ini"), join(configDir, "DeadByDaylight/Config/DefaultEngine.ini")];
  const config = profilesModule.parseCollisionConfig(await Promise.all(iniFiles.map((file) => readFile(file, "utf8"))));
  for (const { pawn } of ROLES) if (!profilesModule.findProfile(config, pawn)) throw new Error(`Profil ${pawn} absent de la configuration.`);

  // Tile grid, extended to every object (exit gates and their corridor lie beyond the last tiles).
  const bounds = { ...scene.gridBounds };
  for (const object of scene.objects) {
    bounds.minX = Math.min(bounds.minX, object.position[0] - GATE_MARGIN);
    bounds.maxX = Math.max(bounds.maxX, object.position[0] + GATE_MARGIN);
    bounds.minY = Math.min(bounds.minY, object.position[1] - GATE_MARGIN);
    bounds.maxY = Math.max(bounds.maxY, object.position[1] + GATE_MARGIN);
  }
  for (const key of ["minX", "minY"]) bounds[key] = Math.floor(bounds[key] / CELL_SIZE) * CELL_SIZE;
  const spec = { originX: bounds.minX, originY: bounds.minY, width: Math.ceil((bounds.maxX - bounds.minX) / CELL_SIZE), height: Math.ceil((bounds.maxY - bounds.minY) / CELL_SIZE), cellSize: CELL_SIZE };
  const agents = { survivor: movement.survivorAgent(), killer: movement.killerAgent() };
  const soups = { survivor: new geometry.TriangleSoup(), killer: new geometry.TriangleSoup() };
  const sightSoups = { opaque: new geometry.TriangleSoup(), soft: new geometry.TriangleSoup() };
  const warnings = new Set();
  const counts = { components: 0, sight: { opaque: 0, soft: 0 }, blocking: { survivor: 0, killer: 0 }, killerOnly: 0, survivorOnly: 0, assumedSolid: 0, unknownProfile: 0, dynamic: 0, ignored: 0, origins: {} };
  const dynamicByObject = new Map();
  const renderCache = new Map();
  const windowBlockers = new Map();
  const gateSwitches = new Map();

  for (const component of collision.components) {
    counts.components += 1;
    const settings = component.collision ?? { profile: null, origin: "none" };
    counts.origins[settings.origin ?? "none"] = (counts.origins[settings.origin ?? "none"] ?? 0) + 1;
    let classification = classifyInstance({ path: component.path });
    const category = classification?.category ?? null;
    const classes = actorClasses(component.path);
    if (classes.includes("BP_Entity_C") || category === "hatch") { counts.ignored += 1; continue; }
    const leaf = component.path.split("/").at(-1);

    let resolved = profilesModule.resolveCollision(config, settings);
    let blocks = { survivor: false, killer: false };
    let assumed = false;
    if (resolved) for (const role of ROLES) blocks[role.id] = profilesModule.blocksPawn(config, resolved, role.pawn);
    if (component.kind === "skeletal" && category && SOLID_GAMEPLAY.has(category) && (!resolved || settings.origin !== "component")) {
      blocks = { survivor: true, killer: true };
      assumed = true;
    } else if (!resolved) {
      if (settings.profile) { counts.unknownProfile += 1; warnings.add(`Profil de collision inconnu : ${settings.profile}`); }
      continue;
    }

    // Dynamic objects: state-dependent geometry, kept out of the base layers.
    let state = null;
    if (category === "pallet") state = /^ColliderDown_Pawn/.test(leaf) ? "down" : blocks.survivor || blocks.killer ? "up" : null;
    else if (category === "breakable") state = blocks.survivor || blocks.killer ? (/Broken/i.test(component.mesh ?? "") ? "destroyed" : "intact") : null;
    const gateIndex = classes.findIndex((name) => GATE_CLASS.test(name));
    if (gateIndex !== -1) {
      const gatePath = component.path.split("/").slice(0, component.path.split("/").indexOf(classes[gateIndex]) + 1).join("/");
      if (/\/SwitchBox_GEN_VARIABLE$/.test(component.path)) {
        const centre = geometry.toScene(geometry.transformPoint(component.matrix, 0, 0, 0));
        (gateSwitches.get(gatePath) ?? gateSwitches.set(gatePath, []).get(gatePath)).push(centre);
      }
      // Barrier and door leaves: present while the gate is closed.
      if (classes.includes("BP_EscapeBlocker_C") || component.kind === "skeletal") {
        state = "closed";
        classification = { category: "exitGate", objectPath: gatePath };
      }
    }
    if (category === "pallet" && state === "down") blocks = { survivor: true, killer: true };
    // Line of sight: opaque when the Visibility trace channel is blocked; foliage (overlaps it) is a soft occluder.
    let sight = null;
    if (assumed) sight = "opaque";
    else if (resolved && profilesModule.blocksTrace(resolved, "Visibility")) sight = "opaque";
    else if (resolved && profilesModule.hasQueries(resolved.enabled) && resolved.response("Visibility") === "Overlap" && /Foliage/i.test(settings.profile ?? "")) sight = "soft";
    if (!blocks.survivor && !blocks.killer && !sight) continue;

    const shapes = await componentShapes(component, collision.meshes, rawDir, geometry, renderCache, warnings);
    if (!shapes.length) continue;
    if (!state && sight) {
      counts.sight[sight] += 1;
      for (const shape of shapes) geometry.addMesh(sightSoups[sight], shape.positions, shape.indices, shape.matrix, 0);
    }
    if (!blocks.survivor && !blocks.killer) continue;
    if (state) {
      counts.dynamic += 1;
      const key = classification.objectPath;
      let entry = dynamicByObject.get(key);
      if (!entry) { entry = { category: classification.category, objectPath: key, states: {} }; dynamicByObject.set(key, entry); }
      (entry.states[state] ??= []).push({ shapes, blocks });
      continue;
    }
    if (category === "vault" && component.kind === "box") {
      const key = classification.objectPath;
      if (!windowBlockers.has(key)) windowBlockers.set(key, []);
      windowBlockers.get(key).push(...sceneVertices(shapes, geometry));
    }
    if (assumed) counts.assumedSolid += 1;
    if (blocks.survivor && !blocks.killer) counts.survivorOnly += 1;
    if (blocks.killer && !blocks.survivor) counts.killerOnly += 1;
    const walkable = !assumed && resolved && profilesModule.isWalkableSurface(config, resolved) ? heightfield.SURFACE_WALKABLE : 0;
    for (const role of ROLES) {
      if (!blocks[role.id]) continue;
      counts.blocking[role.id] += 1;
      for (const shape of shapes) geometry.addMesh(soups[role.id], shape.positions, shape.indices, shape.matrix, walkable);
    }
  }

  const slope = movement.walkableSlopeCos();
  const layers = [];
  const graphs = {};
  for (const role of ROLES) {
    const spans = navmesh.buildOpenSpans(soups[role.id], spec, agents[role.id], slope);
    layers.push({ role: role.id, spans });
    graphs[role.id] = graphModule.buildNavGraph(spans, agents[role.id]);
  }

  // Scene objects ↔ collision object paths.
  const objectFor = (objectPath, points, category = null) => {
    const suffix = objectPath.split("/").slice(-3).join("/");
    const candidates = category === "exitGate" ? scene.objects.filter((object) => object.category === "exitGate") : scene.objects.filter((object) => object.path === suffix);
    if (candidates.length <= 1) return candidates[0] ?? null;
    const [x, y] = points.length ? points.reduce((sum, point) => [sum[0] + point[0] / points.length, sum[1] + point[1] / points.length], [0, 0]) : [0, 0];
    return candidates.reduce((best, object) => (Math.hypot(object.position[0] - x, object.position[1] - y) < Math.hypot(best.position[0] - x, best.position[1] - y) ? object : best));
  };

  const dynamicObjects = [];
  const links = [];
  for (const entry of dynamicByObject.values()) {
    const allPoints = Object.values(entry.states).flatMap((list) => list.flatMap((item) => sceneVertices(item.shapes, geometry)));
    const object = objectFor(entry.objectPath, allPoints, entry.category === "exitGate" ? "exitGate" : null);
    const states = {};
    for (const [state, items] of Object.entries(entry.states)) {
      states[state] = {};
      for (const role of ROLES) {
        const nodes = new Set();
        for (const item of items) {
          if (!item.blocks[role.id]) continue;
          // One hull per collision shape: a hull over several shapes would fill the space between them.
          for (const shape of item.shapes) {
            const points = sceneVertices([shape], geometry);
            const zs = points.map((point) => point[2]);
            for (const node of footprintNodes(graphs[role.id], convexHull2d(points), Math.min(...zs), Math.max(...zs), graphModule)) nodes.add(node);
          }
        }
        states[state][role.id] = [...nodes].sort((a, b) => a - b);
      }
    }
    const id = object?.id ?? `dyn-${dynamicObjects.length}`;
    const switches = gateSwitches.get(entry.objectPath) ?? [];
    const lever = switches[0] ? { position: switches[0].map(Math.round), nodes: Object.fromEntries(ROLES.map((role) => [role.id, graphModule.nearestWalkable(graphs[role.id], switches[0][0], switches[0][1], switches[0][2] - 100, 200)])) } : undefined;
    dynamicObjects.push({ id, objectId: object?.id ?? null, category: entry.category, path: entry.objectPath.split("/").slice(-3).join("/"), states, ...(lever ? { lever } : {}) });
    if (!object) warnings.add(`Objet dynamique sans correspondance dans la scène : ${entry.objectPath}`);
    // Crossings of a dropped pallet / an intact breakable wall.
    const blocker = entry.category === "pallet" ? entry.states.down : entry.category === "breakable" ? entry.states.intact : null;
    if (blocker) {
      const points = blocker.flatMap((item) => sceneVertices(item.shapes, geometry));
      for (const role of ROLES) {
        const link = crossing(points, graphs[role.id], graphModule);
        if (!link) { warnings.add(`Passage introuvable (${role.id}) : ${entry.category} ${id}`); continue; }
        links.push({ id: `${id}:${role.id}`, objectId: id, category: entry.category, layer: role.id, from: link.from, to: link.to, centre: link.centre, axis: link.axis.map((value) => Math.round(value * 1000) / 1000), width: Math.round(link.width) });
      }
    }
  }
  for (const [objectPath, points] of windowBlockers) {
    const object = objectFor(objectPath, points);
    const id = object?.id ?? `win-${links.length}`;
    for (const role of ROLES) {
      const link = crossing(points, graphs[role.id], graphModule);
      if (!link) { warnings.add(`Passage introuvable (${role.id}) : fenêtre ${id}`); continue; }
      links.push({ id: `${id}:${role.id}`, objectId: id, category: "vault", layer: role.id, from: link.from, to: link.to, centre: link.centre, axis: link.axis.map((value) => Math.round(value * 1000) / 1000), width: Math.round(link.width) });
    }
  }

  // Anchors: nearest usable node of every object and potential location, per layer.
  const anchor = (position) => Object.fromEntries(ROLES.map((role) => [role.id, graphModule.nearestWalkable(graphs[role.id], position[0], position[1], position[2], 250)]));
  const anchors = {
    objects: Object.fromEntries(scene.objects.map((object) => [object.id, anchor(object.position)])),
    potential: (scene.potential ?? []).map((point) => anchor(point.position)),
  };

  const stats = {};
  for (const role of ROLES) {
    const graph = graphs[role.id];
    const sizes = new Map();
    let walkable = 0;
    for (let node = 0; node < graph.nodeCount; node += 1) {
      if (!graph.walkable[node]) continue;
      walkable += 1;
      sizes.set(graph.component[node], (sizes.get(graph.component[node]) ?? 0) + 1);
    }
    const ordered = [...sizes.values()].sort((a, b) => b - a);
    const cellArea = (CELL_SIZE / 100) ** 2;
    stats[role.id] = {
      nodes: graph.nodeCount,
      walkableNodes: walkable,
      walkableArea: Math.round(walkable * cellArea),
      mainComponentArea: Math.round((ordered[0] ?? 0) * cellArea),
      isolatedArea: Math.round((walkable - (ordered[0] ?? 0)) * cellArea),
      components: ordered.length,
      drops: graph.drops.length,
      triangles: soups[role.id].count,
    };
  }

  const bytes = format.encodeNavLayers(layers);
  const compressed = gzipSync(bytes, { level: 9 });
  await mkdir(variantDir, { recursive: true });
  await writeFile(join(variantDir, "nav.bin"), compressed);

  // Occluders for lines of sight (vis.bin): solid spans of opaque and soft (foliage) collision.
  const sightFields = [];
  for (const name of ["opaque", "soft"]) {
    const field = new heightfield.Heightfield(spec);
    field.rasterize(sightSoups[name], { walkableSlopeCos: 1, mergeThreshold: 0 });
    sightFields.push({ name, field: visibility.spanField(field) });
  }
  const sightBytes = gzipSync(visibility.encodeSpanFields(sightFields), { level: 9 });
  await writeFile(join(variantDir, "vis.bin"), sightBytes);
  const meta = {
    schemaVersion: NAV_SCHEMA_VERSION,
    formatVersion: format.NAV_FORMAT_VERSION,
    mapId,
    seed,
    generatedAt: new Date().toISOString(),
    source: { collision: collisionFile.split(/[\\/]/).slice(-1)[0], build: collision.build ?? null, package: collision.package, navKey },
    frame: "Repère de la scène (cm, Z vers le haut), identique à scene.json",
    grid: spec,
    roles: Object.fromEntries(ROLES.map((role) => [role.id, { pawnProfile: role.pawn, ...agents[role.id] }])),
    walkableFloorAngle: Math.round(Math.acos(slope) * 180 / Math.PI * 1000) / 1000,
    rules: [
      "Obstacles : formes de collision du jeu (BodySetup, composants de forme, corps physiques) des composants qui bloquent la capsule du rôle selon les profils de DefaultEngine.ini.",
      "Sol : surfaces dont la pente est inférieure à l'angle praticable et qui bloquent le canal « Walkable » (profils Ground, BlockAll, WalkableStructure…).",
      "Maillages squelettiques des générateurs, casiers, coffres, crochets, totems et portes : considérés solides (valeur par défaut du moteur non lisible).",
      "Palettes, murs destructibles et vantaux des portes : hors grille de base, appliqués selon l'état choisi dans le scénario.",
    ],
    counts: { ...counts, links: links.length, dynamicObjects: dynamicObjects.length },
    stats,
    dynamicObjects,
    links,
    anchors,
    warnings: [...warnings],
    sizes: { navBin: compressed.length, raw: bytes.length, visBin: sightBytes.length },
    seconds: Math.round((performance.now() - started) / 100) / 10,
  };
  await writeFile(join(variantDir, "nav.json"), JSON.stringify(meta));
  return meta;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.map || !args.seed) {
    console.error("usage: node scripts/maps/build-nav.mjs --map <id> --seed <n> [--collision file] [--raw dir] [--out dir] [--config dir]");
    process.exit(2);
  }
  const webRoot = resolve(args.out ?? join(root, ".data/maps/web"));
  const collisionFile = resolve(args.collision ?? join(root, ".data/maps/collision", `${args.map}.seed-${args.seed}.json`));
  let rawDir = args.raw ? resolve(args.raw) : null;
  if (!rawDir) {
    const manifest = JSON.parse(await readFile(join(root, "src/data/generated/maps-manifest.json"), "utf8"));
    const entry = manifest.maps.find((map) => map.id === args.map);
    const legacy = join(root, ".data/maps/raw", args.map, "shared");
    rawDir = existsSync(legacy) ? legacy : join(root, ".data/maps/raw", entry?.package?.split("/").at(-2) ?? "");
  }
  const meta = await buildNav({ mapId: args.map, seed: Number(args.seed), collisionFile, rawDir, webRoot, configDir: resolve(args.config ?? join(root, ".data/maps/collision/config")), navKey: args["nav-key"] ?? null });
  console.log(JSON.stringify({ map: meta.mapId, seed: meta.seed, seconds: meta.seconds, stats: meta.stats, counts: meta.counts, sizes: meta.sizes, warnings: meta.warnings.slice(0, 20) }, null, 1));
}
