/**
 * Classification of the placed assets of a generated map.
 *
 * Interactive objects are identified by the Unreal class of the actor that owns the component, read from the
 * prim path written by the exporter (".../<ActorClass>_C/<Component>/..."), never by fuzzy file-name search.
 * Rendering filters (helper volumes, alternate object states) are separate from the gameplay classification.
 */

/** Gameplay categories shown in the viewer. Order = toolbar order. */
export const CATEGORIES = [
  { id: "generator", label: "Générateurs", color: "#ffd23f", classes: /^(BP_Editor_Generator|BP_Generator\w*|GeneratorStandard\w*)_C$/ },
  { id: "locker", label: "Casiers", color: "#3d8bff", classes: /^(ClosetStandard\w*|BP_Editor_Locker\w*|BP_Closet\w*)_C$/ },
  { id: "chest", label: "Coffres", color: "#ff8c1a", classes: /^(BP_Chest\w*|BP_Searchable\w*)_C$/ },
  { id: "hatch", label: "Trappe", color: "#a35cff", classes: /^(BP_Hatch\w*|HatchStandard\w*)_C$/ },
  { id: "pallet", label: "Palettes", color: "#ff3b3b", classes: /^(BP_Pallet\w*|BP_Bookshelf\w*|PalletStandard\w*)_C$/ },
  { id: "vault", label: "Fenêtres et passages", color: "#22e3ff", classes: /^(WindowStandard\w*|BP_Window\w*)_C$/ },
  { id: "basement", label: "Sous-sol", color: "#ff3bd5", classes: /^BP_ST_(?:[A-Za-z]+_)?Basement_?\d*_C$/ }, // BP_ST_Basement_C, BP_ST_Basement01_C, BP_ST_ECL_Basement_01_C (not …BasementCover)
  { id: "hook", label: "Crochets", color: "#d9d9d9", classes: /^(BP_SmallMeatLocker\w*|BP_MeatLocker\w*|MeatLocker\w*)_C$/ },
  { id: "totem", label: "Totems", color: "#8bdc5a", classes: /^(BP_TotemBase\w*|BP_Totem\w*)_C$/ },
  { id: "exitGate", label: "Portes de sortie", color: "#4cffa1", classes: /^BP_\w*ExitGate\w*_C$/ },
  { id: "breakable", label: "Murs destructibles", color: "#c08457", classes: /^BP_Breakable\w*_C$/ },
  // Start locations: typed TileSpawnPoint components of the tiles (never actors), shown as potential points only.
  { id: "survivorSpawn", label: "Apparition des survivants", color: "#39ff14", classes: /(?!)/ },
  { id: "killerSpawn", label: "Apparition du tueur", color: "#ff2a6d", classes: /(?!)/ },
];

/** Assets never rendered: collision / helper volumes, sky, and alternate states of interactive objects. */
// Rules apply to in-game asset paths ("/Game/Meshes/..."), never to local file paths.
const HELPER_ASSET = /^\/Game\/StarterContent\/Shapes\/|^\/Engine\/BasicShapes\/|_Collision$|_NavCol$|SkySphere|SM_Moon_Plane|LightCone/i;
const ALTERNATE_STATE_ASSET = /_VAT$|Broken|_Destroy|\/Entity_Objects\/|EntitySpikes|InterruptorBlocker|EscapeBlocker|SM_FxMeatHook|SM_fxSwitchpanel|DoorProgressLights/i;
const HELPER_CLASS = /^(K32KillerPodRestrictedZoneBox|BP_COM_EventSpawnerRift\w*|BP_Editor_(?!Generator|Locker)\w*)_C$/;
const FOLIAGE_ASSET = /\/_Foliage\/|\/Vegetations?\/|Grass|Fern|Weed|Bush|Leaves|Tree|Ivy|Plant/i;
const TERRAIN_ASSET = /\/Tiles\/|_Tile_\d|SM_GT_|Ground|Terrain|Landscape/i;
const STRUCTURE_ASSET = /\/Structures?\/|_WL_|Wall|Floor|Stair|Roof|Ceiling|Building|Shack|Warehouse|Tower|Basement/i;

export function isRenderable(instance) {
  if (HELPER_ASSET.test(instance.asset) || ALTERNATE_STATE_ASSET.test(instance.asset)) return false;
  return !actorClasses(instance.path).some((name) => HELPER_CLASS.test(name));
}

/** Render layer, used for progressive loading, distance culling and quality presets. */
export function renderLayer(instance, category) {
  if (category) return "interactive";
  if (FOLIAGE_ASSET.test(instance.asset) && !/Rock|Boulder|Stump/i.test(instance.asset)) return "foliage";
  if (TERRAIN_ASSET.test(instance.asset)) return "terrain";
  if (STRUCTURE_ASSET.test(instance.asset)) return "structure";
  return "prop";
}

export function actorClasses(path) {
  return path.split("/").filter((segment) => /_C$/.test(segment));
}

/**
 * Category of the deepest gameplay actor that owns this instance, with the path of that actor
 * (all instances sharing it form one interactive object).
 */
export function classifyInstance(instance) {
  const segments = instance.path.split("/");
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (!/_C$/.test(segment) || /^BP_TL_/.test(segment)) continue;
    const category = CATEGORIES.find((item) => item.classes.test(segment));
    if (category) return { category: category.id, actorClass: segment, objectPath: segments.slice(0, index + 1).join("/") };
  }
  return null;
}

/** Tile grid cell of a prim path ("/Map/Tile_3_6_..."), or null outside tiles. */
export function tileOf(path) {
  const match = /\/Tile_(\d+)_(\d+)_/.exec(path);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function translationOf(matrix) {
  return [matrix[12], matrix[13], matrix[14]];
}

/** Yaw in degrees around Z of a column-major matrix. */
export function yawOf(matrix) {
  return Math.round((Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI * 10) / 10;
}

/**
 * Groups classified instances into interactive objects. Position = the actor root, approximated by the
 * first instance of the actor (component offsets inside these blueprints are small and zero for roots).
 */
export function buildObjects(instances) {
  const objects = new Map();
  for (const instance of instances) {
    const classification = classifyInstance(instance);
    if (!classification) continue;
    let object = objects.get(classification.objectPath);
    if (!object) {
      object = { id: `obj-${objects.size}`, category: classification.category, actorClass: classification.actorClass, path: classification.objectPath, tile: tileOf(classification.objectPath), position: translationOf(instance.matrix), yaw: yawOf(instance.matrix), assets: new Set(), instanceCount: 0 };
      objects.set(classification.objectPath, object);
    }
    object.instanceCount += 1;
    object.assets.add(instance.asset.split("/").pop());
  }
  return [...objects.values()].map((object) => ({ ...object, assets: [...object.assets] }));
}

/**
 * Some placements produce the same object twice at the same spot (e.g. an editor visualisation and the spawned
 * actor). Objects of the same category closer than `toleranceCm` are merged.
 */
export function mergeCoincidentObjects(objects, toleranceCm = 30) {
  const kept = [];
  for (const object of objects) {
    const twin = kept.find((other) => other.category === object.category && Math.hypot(other.position[0] - object.position[0], other.position[1] - object.position[1], other.position[2] - object.position[2]) < toleranceCm);
    if (twin) (twin.duplicates ??= []).push(object.path);
    else kept.push(object);
  }
  return kept;
}
