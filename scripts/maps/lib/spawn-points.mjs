/**
 * Potential spawn points of a generated map, read from the tile Blueprints (JSON exports of
 * DeadByDaylight/Content/Blueprints/Tiles, written by `dbd-extractor export`).
 *
 * Every tile declares candidate locations:
 *  - ActorSpawner components: candidate actors (closet, pallet, window, hook, chest, hatch, totem, breakable
 *    wall, basement…) activated or not by the procedural generation;
 *  - TileSpawnPoint components: typed points (InteractableObject = generator locations, survivors, killer…).
 * Components are placed through the construction script tree (SCS_Node), may be attached to components inherited
 * from the parent Blueprint (TileBase01), and inherited components may be overridden by the tile
 * (InheritableComponentHandler). Missing properties come from the component's template (archetype).
 *
 * Only components declared by the tile Blueprints are read: spawners nested in child actors (for example inside
 * the basement Blueprint) are not expanded. Nothing is guessed: a component that cannot be placed is skipped.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CATEGORIES } from "./classify.mjs";
import { composeMatrix, IDENTITY, multiplyMatrices } from "./usda-scene.mjs";

/** Gameplay element types of ActorSpawner without a candidate class matching a category. */
const ELEMENT_TYPE_CATEGORY = { "EGameplayElementType::MeatLocker_Big": "basement", "EGameplayElementType::Hatch": "hatch" };
const SPAWN_POINT_CATEGORY = {
  "ETileSpawnPointType::InteractableObject": "generator",
  // Start locations: the game picks the actual ones when the trial starts (not part of the generation seed).
  "ETileSpawnPointType::Survivor": "survivorSpawn",
  "ETileSpawnPointType::Killer": "killerSpawn",
};

/** "TileSpawnPoint'TileBase01_C:TileSpawnPoint_0'" → { owner: "TileBase01_C", name: "TileSpawnPoint_0" } */
export function parseObjectName(objectName) {
  const match = /^[^']*'(?:[^:']*\.)?([^:'.]+):([^']+)'$/.exec(objectName ?? "");
  return match ? { owner: match[1], name: match[2] } : null;
}

const lastSegment = (objectName) => /([^.:']+)'?$/.exec(objectName ?? "")?.[1] ?? null;

/** UE rotator (degrees, left-handed) → quaternion [w, x, y, z] (same formula as FRotator::Quaternion). */
export function rotatorQuaternion({ Pitch = 0, Yaw = 0, Roll = 0 } = {}) {
  const half = Math.PI / 360;
  const [sp, cp] = [Math.sin(Pitch * half), Math.cos(Pitch * half)];
  const [sy, cy] = [Math.sin(Yaw * half), Math.cos(Yaw * half)];
  const [sr, cr] = [Math.sin(Roll * half), Math.cos(Roll * half)];
  return [cr * cp * cy + sr * sp * sy, cr * sp * sy - sr * cp * cy, -cr * sp * cy - sr * cp * sy, cr * cp * sy - sr * sp * cy];
}

export function relativeMatrix(properties) {
  const location = properties.RelativeLocation ?? {};
  const scale = properties.RelativeScale3D ?? {};
  return composeMatrix([location.X ?? 0, location.Y ?? 0, location.Z ?? 0], rotatorQuaternion(properties.RelativeRotation), [scale.X ?? 1, scale.Y ?? 1, scale.Z ?? 1]);
}

/** "/Game/Blueprints/Tiles/TileBase01.16" or "/Game/X/BP_Y.BP_Y_C" → "/game/blueprints/tiles/tilebase01" */
export function gamePathKey(objectPath) {
  const match = /^(\/Game\/[^.]+)/i.exec(objectPath ?? "");
  return match ? match[1].toLowerCase() : null;
}

/**
 * Lazy loader of Blueprint exports. Several Blueprints share a name in different realm folders
 * (e.g. BP_TL_Fr_16x16_HD02 in 01-Industrial and 23-Applepie): a reference is resolved by its game path when
 * known, otherwise by name, preferring a file in the hinted folder.
 */
export class BlueprintLibrary {
  constructor(byName, byPath) {
    this.byName = byName;
    this.byPath = byPath;
    this.cache = new Map();
  }

  static async fromDirectory(...directories) {
    const byName = new Map();
    const byPath = new Map();
    for (const directory of directories.flat()) {
      for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith("_")) continue;
        const file = join(entry.parentPath ?? entry.path, entry.name);
        const name = entry.name.slice(0, -5).toLowerCase();
        byName.set(name, [...(byName.get(name) ?? []), file]);
        const content = /[\\/]DeadByDaylight[\\/]Content[\\/](.+)\.json$/.exec(file);
        if (content) byPath.set(`/game/${content[1].replaceAll("\\", "/").toLowerCase()}`, file);
      }
    }
    return new BlueprintLibrary(byName, byPath);
  }

  /** @param {string} className "BP_X" or "BP_X_C" @param {{ path?: string|null, folder?: string|null }} hint */
  resolve(className, { path = null, folder = null } = {}) {
    const exact = path ? this.byPath.get(gamePathKey(path) ?? "") : null;
    if (exact) return exact;
    const candidates = this.byName.get(className.replace(/_C$/, "").toLowerCase()) ?? [];
    const normalizedFolder = folder?.toLowerCase();
    return candidates.find((file) => normalizedFolder && file.replaceAll("\\", "/").toLowerCase().includes(`/${normalizedFolder}/`)) ?? candidates[0] ?? null;
  }

  async load(className, hint = {}) {
    const name = className.replace(/_C$/, "");
    const file = this.resolve(name, hint);
    if (!file) return null;
    if (!this.cache.has(file)) this.cache.set(file, readFile(file, "utf8").then((text) => parseBlueprint(name, JSON.parse(text).flat())));
    return this.cache.get(file);
  }
}

/** Indexes one Blueprint export: component templates, construction script nodes, overrides, parent class. */
export function parseBlueprint(name, exports) {
  const className = `${name}_C`;
  const objects = new Map();
  const nodes = new Map();
  const overrides = [];
  let parentClass = null;
  let parentPath = null;
  for (const entry of exports) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.Type === "BlueprintGeneratedClass" && entry.Name === className) {
      const parent = entry.Super ?? entry.SuperStruct;
      parentClass = lastSegment(parent?.ObjectName)?.replace(/'$/, "") ?? null;
      parentPath = parent?.ObjectPath ?? null;
    }
    else if (entry.Type === "SCS_Node") {
      const properties = entry.Properties ?? {};
      const template = parseObjectName(properties.ComponentTemplate?.ObjectName);
      nodes.set(entry.Name, {
        component: template?.name ?? null,
        variable: properties.InternalVariableName ?? null,
        children: (properties.ChildNodes ?? []).map((child) => lastSegment(child?.ObjectName)).filter(Boolean),
        parentVariable: properties.ParentComponentOrVariableName ?? null,
        parentOwner: properties.ParentComponentOwnerClassName ?? null,
      });
    } else if (entry.Type === "InheritableComponentHandler") {
      for (const record of entry.Properties?.Records ?? []) {
        const template = parseObjectName(record.ComponentTemplate?.ObjectName);
        const owner = lastSegment(record.ComponentKey?.OwnerClass?.ObjectName)?.replace(/'$/, "");
        if (template && owner && record.ComponentKey?.SCSVariableName) overrides.push({ owner, variable: record.ComponentKey.SCSVariableName, component: template.name });
      }
    } else if (entry.Name) objects.set(entry.Name, entry);
  }
  // Parent node of each node of this construction script.
  const parentNode = new Map();
  for (const [nodeName, node] of nodes) for (const child of node.children) parentNode.set(child, nodeName);
  return { name, className, parentClass, parentPath, objects, nodes, parentNode, overrides };
}

/** Properties of a component merged with its template chain (own values win). */
async function resolveProperties(library, blueprint, object, depth = 0) {
  if (!object || depth > 8) return {};
  const template = parseObjectName(object.Template?.ObjectName);
  let inherited = {};
  if (template) {
    const owner = template.owner === blueprint.className ? blueprint : await library.load(template.owner, { path: object.Template?.ObjectPath });
    if (owner) inherited = await resolveProperties(library, owner, owner.objects.get(template.name), depth + 1);
  }
  return { ...inherited, ...(object.Properties ?? {}), __type: object.Type ?? inherited.__type };
}

/**
 * Components of a tile class (its own, the inherited ones and those of nested child actors) with their
 * actor-space matrix (UE space, cm).
 * @returns {Promise<Array<{ key: string, name: string, type: string, properties: object, matrix: number[] }>>}
 */
export async function tileComponents(library, tileClass, depth = 0, hint = {}, ancestors = new Set()) {
  const own = (await actorComponents(library, tileClass, hint)).map((component) => ({ ...component, tokens: [], via: [] }));
  if (depth >= 5) return own;
  const nested = [];
  library.nested ??= new Map();
  const self = library.resolve(tileClass, hint) ?? tileClass;
  const chain = new Set([...ancestors, self]);
  const expand = async (component, childClass, path, condition) => {
    const cacheKey = library.resolve(childClass, { path }) ?? childClass;
    // An actor that (directly or not) spawns itself would wait on its own pending result: cycles are cut.
    if (chain.has(cacheKey)) return;
    if (!library.nested.has(cacheKey)) library.nested.set(cacheKey, tileComponents(library, childClass, depth + 1, { path }, chain));
    for (const child of await library.nested.get(cacheKey)) {
      nested.push({
        ...child,
        key: `${component.key}>${child.key}`,
        matrix: multiplyMatrices(component.matrix, child.matrix),
        // Prim path segments of the realised actor: "<component>/<Class>_C/…/<child component>".
        tokens: [component.name, `${childClass}_C`, ...child.tokens],
        via: [...(condition ? [condition] : []), ...child.via],
      });
    }
  };
  for (const component of own) {
    if (component.type === "ChildActorComponent") {
      const childClass = lastSegment(component.properties.ChildActorClass?.ObjectName)?.replace(/'$/, "").replace(/_C$/, "");
      if (childClass) await expand(component, childClass, component.properties.ChildActorClass?.ObjectPath, null);
    } else if (component.type === "ActorSpawner") {
      // A spawner choosing between actors (wall arrangements, sub-scenes, the basement…): the spawn points of a
      // candidate are potential only if that candidate is chosen. Gameplay objects themselves are leaves.
      for (const element of [...(component.properties.ActivatedSceneElement ?? []), ...(component.properties.DeactivatedSceneElement ?? [])]) {
        const candidate = lastSegment(element?.SceneElement?.AssetPathName)?.replace(/_C$/, "");
        if (!candidate || CATEGORIES.some((category) => category.classes.test(`${candidate}_C`))) continue;
        await expand(component, candidate, element.SceneElement.AssetPathName, { spawner: component.name, candidate });
      }
    }
  }
  return [...own, ...nested];
}

async function actorComponents(library, tileClass, hint) {
  const chain = [];
  for (let current = await library.load(tileClass, hint); current && chain.length < 8; current = current.parentClass ? await library.load(current.parentClass, { path: current.parentPath, folder: hint.folder }) : null) chain.push(current);
  if (!chain.length) return [];
  const byClass = new Map(chain.map((blueprint) => [blueprint.className, blueprint]));
  const resolved = new Map();
  const resolving = new Set();

  async function component(blueprint, nodeName) {
    const key = `${blueprint.className}:${nodeName}`;
    if (resolved.has(key)) return resolved.get(key);
    if (resolving.has(key)) return null;
    resolving.add(key);
    const node = blueprint.nodes.get(nodeName);
    let parentMatrix = IDENTITY;
    const parentNodeName = blueprint.parentNode.get(nodeName);
    if (parentNodeName) parentMatrix = (await component(blueprint, parentNodeName))?.matrix ?? IDENTITY;
    else if (node.parentVariable && node.parentOwner && byClass.has(node.parentOwner)) {
      const owner = byClass.get(node.parentOwner);
      const target = [...owner.nodes].find(([, candidate]) => candidate.variable === node.parentVariable || candidate.component === node.parentVariable);
      if (target) parentMatrix = (await component(owner, target[0]))?.matrix ?? IDENTITY;
    }
    // The most derived override of an inherited component replaces its template.
    let holder = blueprint;
    let object = blueprint.objects.get(node.component);
    for (const derived of chain) {
      if (derived === blueprint) break;
      const override = derived.overrides.find((record) => record.owner === blueprint.className && record.variable === node.variable);
      if (override && derived.objects.has(override.component)) { holder = derived; object = derived.objects.get(override.component); break; }
    }
    const properties = await resolveProperties(library, holder, object);
    // Root components carry the actor transform (the tile placement): their relative transform is not applied.
    const isRoot = !parentNodeName && !node.parentVariable;
    const matrix = isRoot ? IDENTITY : multiplyMatrices(parentMatrix, relativeMatrix(properties));
    const result = { key, name: node.component, type: properties.__type ?? null, properties, matrix };
    resolved.set(key, result);
    resolving.delete(key);
    return result;
  }

  const list = [];
  for (const blueprint of chain) for (const nodeName of blueprint.nodes.keys()) {
    const item = await component(blueprint, nodeName);
    if (item) list.push(item);
  }
  return list;
}

/** Category and candidates of a spawn component, or null when it does not spawn a tracked category. */
export function spawnCategory(component) {
  const properties = component.properties;
  if (component.type === "TileSpawnPoint") {
    const category = SPAWN_POINT_CATEGORY[properties.TileSpawnPointType];
    return category ? { category, source: "TileSpawnPoint", candidates: [], weight: properties.Weight ?? null } : null;
  }
  if (component.type !== "ActorSpawner") return null;
  const candidates = (properties.ActivatedSceneElement ?? []).map((element) => lastSegment(element?.SceneElement?.AssetPathName)).filter(Boolean);
  const fromClass = candidates.map((candidate) => CATEGORIES.find((item) => item.classes.test(candidate))?.id).find(Boolean);
  const category = fromClass ?? ELEMENT_TYPE_CATEGORY[properties.Type] ?? null;
  if (!category) return null;
  const inactive = (properties.DeactivatedSceneElement ?? []).map((element) => lastSegment(element?.SceneElement?.AssetPathName)).filter(Boolean);
  return { category, source: "ActorSpawner", candidates, inactive, weight: properties.Weight ?? null };
}

/** UE actor-space point (cm) → world point of the USD export (Y mirrored, then the tile placement). */
export function placePoint(tileMatrix, ueMatrix) {
  const [x, y, z] = [ueMatrix[12], -ueMatrix[13], ueMatrix[14]];
  const m = tileMatrix;
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

/**
 * Potential spawn points of every tile of a variant, matched with the objects present in it.
 * @param {{ x: number, y: number, blueprint: string, matrix: number[] }[]} tiles
 * @param {{ category: string, position: number[], path: string }[]} objects  present objects (full prim paths)
 */
export async function potentialSpawnPoints(library, tiles, objects, { toleranceCm = 60, folder = null } = {}) {
  const points = [];
  const missing = new Set();
  const cache = new Map();
  for (const tile of tiles) {
    if (!cache.has(tile.blueprint)) cache.set(tile.blueprint, tileComponents(library, tile.blueprint, 0, { folder }));
    const components = await cache.get(tile.blueprint);
    if (!components.length) { missing.add(tile.blueprint); continue; }
    const prefix = `/Tile_${tile.x}_${tile.y}_${tile.blueprint}_C/`;
    for (const component of components) {
      const spawn = spawnCategory(component);
      if (!spawn) continue;
      const position = placePoint(tile.matrix, component.matrix);
      // The exporter writes a spawned actor either inside the tile ("/Tile_x_y_<Tile>_C/…/<Spawner>/<Actor>") or
      // in its own scope named after the spawner ("/Tile_x_y_<Spawner>/Placement/<Actor>"). The actor root can be
      // offset from its first mesh: the path is the reliable link, the distance only a fallback.
      const ownScope = `/Tile_${tile.x}_${tile.y}_${component.name}/`;
      const inTile = (path) => path.includes(prefix) && [...component.tokens, component.name].every((token) => path.includes(`/${token}/`));
      const byPath = objects.findIndex((object) => object.category === spawn.category && (object.path.includes(ownScope) || inTile(object.path)));
      const realized = byPath >= 0 ? byPath : objects.findIndex((object) => object.category === spawn.category
        && Math.hypot(object.position[0] - position[0], object.position[1] - position[1], object.position[2] - position[2]) < toleranceCm);
      points.push({
        ...spawn, name: component.name, tile: [tile.x, tile.y], position: position.map((value) => Math.round(value)),
        realized: realized >= 0 ? realized : null,
        ...(component.via.length ? { conditions: component.via } : {}),
      });
    }
  }
  return { points: dedupe(points), missingBlueprints: [...missing] };
}

/** Same category at the same spot (a spawner declared twice through inheritance) counts once. */
function dedupe(points) {
  const kept = [];
  for (const point of points) {
    const twin = kept.find((other) => other.category === point.category && Math.hypot(other.position[0] - point.position[0], other.position[1] - point.position[1], other.position[2] - point.position[2]) < 10);
    if (!twin) kept.push(point);
    else if (twin.realized === null && point.realized !== null) twin.realized = point.realized;
  }
  return kept;
}
