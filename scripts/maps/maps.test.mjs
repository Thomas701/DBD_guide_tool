import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildObjects, classifyInstance, isRenderable, mergeCoincidentObjects, renderLayer, yawOf } from "./lib/classify.mjs";
import { diffScenes } from "./lib/report.mjs";
import { detectLevels, distanceStats, gridShape, levelOf, variantStats } from "./lib/stats.mjs";
import { composeMatrix, expandInstancers, gameAssetPath, multiplyMatrices, readUsdaWorld } from "./lib/usda-scene.mjs";
import { parseNumberArray, readUsdaMesh } from "./lib/usda-mesh.mjs";

const close = (actual, expected, epsilon = 1e-6) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < epsilon, `${index}: ${value} ≠ ${expected[index]}`));

test("composeMatrix : translation, quaternion (w, x, y, z) et échelle en colonnes", () => {
  // 90° autour de Z : X → Y.
  const half = Math.SQRT1_2;
  const matrix = composeMatrix([10, 20, 30], [half, 0, 0, half], [2, 2, 2]);
  close(matrix, [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 10, 20, 30, 1]);
  assert.equal(Math.round(yawOf(matrix)), 90);
  close(multiplyMatrices(composeMatrix([1, 0, 0], [1, 0, 0, 0], [1, 1, 1]), matrix), [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 11, 20, 30, 1]);
});

test("gameAssetPath : chemins du jeu indépendants du dossier d'export", () => {
  assert.equal(gameAssetPath("D:\\x\\Ind_CoalTower\\shared\\DeadByDaylight\\Content\\Meshes\\SM_Rock.usda"), "/Game/Meshes/SM_Rock");
  assert.equal(gameAssetPath("/tmp/Engine/Content/BasicShapes/Cube.usda"), "/Engine/BasicShapes/Cube");
});

test("parseNumberArray lit les tableaux USDA de nombres et de tuples", () => {
  assert.deepEqual([...parseNumberArray("[(1, 2.5, -3), (4e2, 0, 1)]")], [1, 2.5, -3, 400, 0, 1]);
});

const WORLD = `#usda 1.0
(
    upAxis = "Z"
)

def Scope "Map"
{
    def Scope "Tile_0_0_BP_TL_Bd_16x16_Test_C"
    {
        def Xform "Placement"
        {
            float3 xformOp:translate = (100, 200, 0)
            quatf xformOp:orient = (1, 0, 0, 0)
            float3 xformOp:scale = (1, 1, 1)
            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]

            def Xform "BP_Editor_Generator_C"
            {
                float3 xformOp:translate = (10, 0, 5)
                quatf xformOp:orient = (1, 0, 0, 0)
                float3 xformOp:scale = (1, 1, 1)

                def Mesh "Body" (
                    prepend references = @./DeadByDaylight/Content/Meshes/SM_Generator.usda@
                )
                {
                    float3 xformOp:translate = (0, 0, 0)
                    quatf xformOp:orient = (1, 0, 0, 0)
                    float3 xformOp:scale = (1, 1, 1)
                }
            }

            def PointInstancer "Grass"
            {
                float3 xformOp:translate = (0, 0, 0)
                quatf xformOp:orient = (1, 0, 0, 0)
                float3 xformOp:scale = (1, 1, 1)
                rel prototypes = [</Map/Tile_0_0_BP_TL_Bd_16x16_Test_C/Placement/Grass/Proto>]
                int[] protoIndices = [0, 0]
                point3f[] positions = [(0, 0, 0), (50, 0, 0)]
                quath[] orientations = [(1, 0, 0, 0), (1, 0, 0, 0)]
                float3[] scales = [(1, 1, 1), (2, 2, 2)]

                def Mesh "Proto" (
                    prepend references = @./DeadByDaylight/Content/Foliage/SM_Grass.usda@
                )
                {
                }
            }
        }
    }
}
`;

const MESH = `#usda 1.0
def Mesh "SM_Quad"
{
    int[] faceVertexCounts = [4]
    int[] faceVertexIndices = [0, 1, 2, 3]
    point3f[] points = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]
    texCoord2f[] primvars:st = [(0, 0), (1, 0), (1, 1), (0, 1)] (
        interpolation = "vertex"
    )
}
`;

test("readUsdaWorld : hiérarchie, transformations, tuiles et PointInstancer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dbd-usda-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "Map.usda");
  await writeFile(file, WORLD);
  const world = await readUsdaWorld(file);
  assert.equal(world.tiles.length, 1);
  assert.deepEqual([world.tiles[0].x, world.tiles[0].y, world.tiles[0].blueprint], [0, 0, "BP_TL_Bd_16x16_Test"]);
  const generator = world.instances.find((instance) => instance.asset === "/Game/Meshes/SM_Generator");
  assert.ok(generator);
  close(generator.matrix.slice(12, 15), [110, 200, 5]);
  const expanded = expandInstancers(world);
  const grass = expanded.filter((instance) => instance.asset === "/Game/Foliage/SM_Grass");
  assert.equal(grass.length, 2, "le prototype est remplacé par ses deux points");
  close(grass[1].matrix.slice(12, 15), [150, 200, 0]);
  assert.equal(grass[1].matrix[0], 2);
});

test("readUsdaMesh : triangulation en éventail et inversion V des UV", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dbd-mesh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "SM_Quad.usda");
  await writeFile(file, MESH);
  const mesh = await readUsdaMesh(file);
  assert.equal(mesh.triangles, 2);
  assert.equal(mesh.positions.length, 12);
  assert.deepEqual([...mesh.uvs.slice(0, 2)], [0, 1], "V inversé (convention glTF)");
  assert.deepEqual([...mesh.sections.flatMap((section) => [...section.indices])], [0, 1, 2, 0, 2, 3]);
});

const instance = (path, asset = "/Game/Meshes/SM_Thing", matrix = composeMatrix([0, 0, 0], [1, 0, 0, 0], [1, 1, 1])) => ({ path, asset, matrix });

test("classification par classe d'acteur, la plus profonde, hors tuiles", () => {
  assert.equal(classifyInstance(instance("/Map/Tile_1_2_BP_TL_St_32x32_X_C/Placement/BP_Editor_Generator_C/Body"))?.category, "generator");
  assert.equal(classifyInstance(instance("/Map/Tile_1_2_BP_TL_X_C/Placement/BP_ST_Basement01_C/ClosetStandard_C/Door"))?.category, "locker");
  assert.equal(classifyInstance(instance("/Map/Tile_1_2_BP_TL_X_C/Placement/BP_ST_Basement01_C/Wall"))?.category, "basement");
  assert.equal(classifyInstance(instance("/Map/Tile_1_2_BP_TL_X_C/Placement/SM_Rock"))?.category ?? null, null);
  assert.equal(isRenderable(instance("/Map/x", "/Engine/BasicShapes/Cube")), false);
  assert.equal(isRenderable(instance("/Map/x", "/Game/Meshes/SM_Generator_VAT")), false);
  assert.equal(renderLayer(instance("/Map/x", "/Game/Environment/_Foliage/SM_Grass01"), null), "foliage");
  assert.equal(renderLayer(instance("/Map/x", "/Game/Environment/_Foliage/SM_Rock01"), null), "prop");
  assert.equal(renderLayer(instance("/Map/x", "/Game/Anything"), "generator"), "interactive");
});

test("objets : regroupement par acteur et fusion des doublons superposés", () => {
  const at = (x) => composeMatrix([x, 0, 0], [1, 0, 0, 0], [1, 1, 1]);
  const objects = buildObjects([
    instance("/Map/T/BP_Editor_Generator_C/Body", "/Game/G", at(0)),
    instance("/Map/T/BP_Editor_Generator_C/Pistons", "/Game/P", at(0)),
    instance("/Map/U/BP_Editor_Generator_C/Body", "/Game/G", at(10)),
    instance("/Map/V/BP_Editor_Generator_C/Body", "/Game/G", at(5000)),
  ]);
  assert.equal(objects.length, 3);
  assert.deepEqual(objects[0].assets.sort(), ["G", "P"]);
  const merged = mergeCoincidentObjects(objects, 30);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].duplicates.length, 1);
});

const tile = (x, y, size = 16) => ({ x, y, blueprint: `BP_TL_Test_${size}x${size}`, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x * 1600, -y * 1600, 0, 1] });

test("grille : périmètre et surface d'une forme en L, tuiles 32×32 centrées", () => {
  const shape = gridShape([tile(0, 0), tile(1, 0), tile(0, 1)]);
  assert.equal(shape.cellSize, 16);
  assert.equal(shape.area, 3 * 256);
  assert.equal(shape.perimeter, 8 * 16);
  // Une tuile 32×32 centrée sur 2×2 cases au milieu de tuiles simples.
  const big = { x: 1, y: 0, blueprint: "BP_TL_Test_32x32", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1.5 * 1600, -0.5 * 1600, 0, 1] };
  const withBig = gridShape([tile(0, 0), tile(0, 1), big]);
  assert.equal(withBig.columns, 3);
  assert.equal(withBig.rows, 2);
  assert.equal(withBig.area, 6 * 256);
});

test("distances entre objets (mètres, à plat)", () => {
  const stats = distanceStats([[0, 0, 0], [3000, 0, 500], [0, 4000, 0]]);
  assert.equal(stats.pairs, 3);
  assert.equal(stats.minPairwise, 30);
  assert.equal(stats.maxPairwise, 50);
  assert.equal(stats.meanPairwise, 40);
  assert.equal(stats.meanNearest, (30 + 30 + 40) / 3 === 33.333333333333336 ? 33.3 : stats.meanNearest);
  assert.equal(distanceStats([[0, 0, 0]]), null);
});

test("niveaux : sous-sol, rez-de-chaussée et étage détectés depuis les hauteurs des objets", () => {
  const objects = [
    ...[0, 10, 20, 5].map((z) => ({ category: "generator", position: [0, 0, z] })),
    ...[400, 410, 420].map((z) => ({ category: "locker", position: [0, 0, z] })),
    { category: "basement", position: [0, 0, -500] },
    { category: "locker", position: [0, 0, -600] },
  ];
  const levels = detectLevels(objects, { basementRange: [-900, -150] });
  assert.deepEqual(levels.map((level) => level.id), ["basement", "ground", "floor-1"]);
  assert.equal(levelOf(-600, levels), "basement");
  assert.equal(levelOf(15, levels), "ground");
  assert.equal(levelOf(415, levels), "floor-1");
  const flat = detectLevels([{ category: "generator", position: [0, 0, 0] }, { category: "generator", position: [0, 0, 300] }]);
  assert.deepEqual(flat.map((level) => level.id), ["ground"], "un objet isolé en hauteur ne crée pas d'étage");
});

test("statistiques de variante : comptes, distances clés et niveaux", () => {
  const objects = [
    { category: "generator", position: [0, 0, 0], level: "ground" },
    { category: "generator", position: [1000, 0, 0], level: "ground" },
    { category: "hatch", position: [0, 500, 0], level: "ground" },
    { category: "exitGate", position: [0, 0, 0], level: "ground" },
    { category: "exitGate", position: [0, 8000, 0], level: "ground" },
  ];
  const stats = variantStats({ tiles: [tile(0, 0), tile(1, 0)], objects, levels: [{ id: "ground", label: "Rez-de-chaussée" }] });
  assert.equal(stats.counts.generator, 2);
  assert.equal(stats.generators.meanPairwise, 10);
  assert.equal(stats.distances.hatchToNearestGenerator, 5);
  assert.equal(stats.distances.betweenExitGates, 80);
  assert.equal(stats.dimensions.perimeter, 96);
  assert.deepEqual(stats.levels, [{ id: "ground", label: "Rez-de-chaussée", objects: 5 }]);
});

test("rapport de différences entre deux conversions", () => {
  const before = { stats: { counts: { locker: 40 }, dimensions: { perimeter: 448, area: 100 }, generators: { meanPairwise: 47.7 } }, levels: [{ id: "ground" }], counts: { instances: 10 } };
  const after = { stats: { counts: { locker: 42, generator: 7 }, dimensions: { perimeter: 448, area: 100 }, generators: { meanPairwise: 47.7 } }, levels: [{ id: "ground" }], counts: { instances: 12 } };
  assert.deepEqual(diffScenes(before, after), ["locker : 40 → 42", "generator : 0 → 7", "instances : 10 → 12"]);
  assert.deepEqual(diffScenes(after, after), []);
});

test("points d'apparition potentiels : héritage, surcharges, attaches, acteurs imbriqués et lien avec les objets présents", async () => {
  const { BlueprintLibrary, parseBlueprint, parseObjectName, placePoint, potentialSpawnPoints, rotatorQuaternion } = await import("./lib/spawn-points.mjs");
  assert.deepEqual(parseObjectName("TileSpawnPoint'TileBase01_C:TileSpawnPoint_0'"), { owner: "TileBase01_C", name: "TileSpawnPoint_0" });
  close(rotatorQuaternion({ Yaw: 90 }), [Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  const node = (name, component, extra = {}) => ({ Type: "SCS_Node", Name: name, Properties: { ComponentTemplate: { ObjectName: `X'${component}'` }, ...extra } });
  // Parent tile: an inherited generator point and a "Gameplay" scene component rotated by 90°.
  const base = parseBlueprint("TileBase", [
    { Type: "BlueprintGeneratedClass", Name: "TileBase_C" },
    node("SCS_Node_1", "TileBase_C:Gameplay_GEN_VARIABLE", { InternalVariableName: "Gameplay", ChildNodes: [{ ObjectName: "SCS_Node'TileBase_C:SimpleConstructionScript_0.SCS_Node_2'" }] }),
    node("SCS_Node_2", "TileBase_C:GeneratorPoint_GEN_VARIABLE", { InternalVariableName: "GeneratorPoint" }),
    { Type: "SceneComponent", Name: "Gameplay_GEN_VARIABLE", Properties: { RelativeLocation: { X: 0, Y: 0, Z: 0 } } },
    { Type: "TileSpawnPoint", Name: "GeneratorPoint_GEN_VARIABLE", Properties: { TileSpawnPointType: "ETileSpawnPointType::InteractableObject", RelativeLocation: { X: 100, Y: 0, Z: 0 } } },
  ]);
  // Child tile: overrides the generator point position, adds a locker spawner attached to the inherited "Gameplay"
  // component, and a wall arrangement spawner whose candidate holds a window spawner.
  const tile = parseBlueprint("BP_TL_Test", [
    { Type: "BlueprintGeneratedClass", Name: "BP_TL_Test_C", Super: { ObjectName: "BlueprintGeneratedClass'TileBase_C'", ObjectPath: "/Game/Tiles/TileBase.1" } },
    { Type: "InheritableComponentHandler", Name: "InheritableComponentHandler", Properties: { Records: [{ ComponentTemplate: { ObjectName: "TileSpawnPoint'BP_TL_Test_C:GeneratorPoint_Override'" }, ComponentKey: { OwnerClass: { ObjectName: "BlueprintGeneratedClass'TileBase_C'" }, SCSVariableName: "GeneratorPoint" } }] } },
    { Type: "TileSpawnPoint", Name: "GeneratorPoint_Override", Template: { ObjectName: "TileSpawnPoint'TileBase_C:GeneratorPoint_GEN_VARIABLE'", ObjectPath: "/Game/Tiles/TileBase.2" }, Properties: { RelativeLocation: { X: 300, Y: 0, Z: 0 } } },
    node("SCS_Node_7", "BP_TL_Test_C:Locker01_GEN_VARIABLE", { ParentComponentOrVariableName: "Gameplay", ParentComponentOwnerClassName: "TileBase_C" }),
    { Type: "ActorSpawner", Name: "Locker01_GEN_VARIABLE", Properties: { ActivatedSceneElement: [{ SceneElement: { AssetPathName: "/Game/Closet/ClosetStandard.ClosetStandard_C" } }], RelativeLocation: { X: 0, Y: 200, Z: 0 } } },
    node("SCS_Node_8", "BP_TL_Test_C:Walls_GEN_VARIABLE"),
    { Type: "ActorSpawner", Name: "Walls_GEN_VARIABLE", Properties: { ActivatedSceneElement: [{ SceneElement: { AssetPathName: "/Game/Walls/BP_WallSet.BP_WallSet_C" } }], RelativeLocation: { X: 0, Y: 0, Z: 0 } } },
  ]);
  const walls = parseBlueprint("BP_WallSet", [
    { Type: "BlueprintGeneratedClass", Name: "BP_WallSet_C" },
    node("SCS_Node_1", "BP_WallSet_C:Root_GEN_VARIABLE", { ChildNodes: [{ ObjectName: "SCS_Node'BP_WallSet_C:SCS.SCS_Node_2'" }] }),
    node("SCS_Node_2", "BP_WallSet_C:ActorSpawner_9"),
    { Type: "SceneComponent", Name: "Root_GEN_VARIABLE", Properties: {} },
    { Type: "ActorSpawner", Name: "ActorSpawner_9", Properties: { ActivatedSceneElement: [{ SceneElement: { AssetPathName: "/Game/Window/WindowStandard.WindowStandard_C" } }], RelativeLocation: { X: 50, Y: 50, Z: 0 } } },
  ]);
  const library = new BlueprintLibrary(new Map(), new Map());
  library.load = async (name) => ({ tilebase: base, bp_tl_test: tile, bp_wallset: walls })[name.replace(/_C$/, "").toLowerCase()] ?? null;
  library.resolve = (name) => name.replace(/_C$/, "").toLowerCase();
  // Tile placed at (1000, 2000, 0) and rotated by 90° around Z (USD space).
  const tileMatrix = composeMatrix([1000, 2000, 0], [Math.SQRT1_2, 0, 0, Math.SQRT1_2], [1, 1, 1]);
  close(placePoint(tileMatrix, composeMatrix([100, 0, 0], [1, 0, 0, 0], [1, 1, 1])), [1000, 2100, 0]);
  const objects = [
    { category: "locker", position: [1200, 2000, 0], path: "/Map/Tile_0_0_BP_TL_Test_C/Placement/Root/Locker01_GEN_VARIABLE/ClosetStandard_C" },
    { category: "vault", position: [0, 0, 0], path: "/Map/Tile_0_0_BP_TL_Test_C/Placement/Walls_GEN_VARIABLE/BP_WallSet_C/Root_GEN_VARIABLE/ActorSpawner_9/WindowStandard_C" },
  ];
  const { points } = await potentialSpawnPoints(library, [{ x: 0, y: 0, blueprint: "BP_TL_Test", matrix: tileMatrix }], objects);
  const generator = points.find((point) => point.category === "generator");
  assert.deepEqual(generator.position, [1000, 2300, 0], "la surcharge de la tuile remplace la position héritée");
  assert.equal(generator.realized, null);
  const locker = points.find((point) => point.category === "locker");
  assert.deepEqual(locker.position, [1200, 2000, 0], "attaché au composant hérité, Y miroir, rotation de la tuile");
  assert.equal(locker.realized, 0);
  const window = points.find((point) => point.category === "vault");
  assert.equal(window.realized, 1, "lié par le chemin malgré une position différente");
  assert.deepEqual(window.conditions, [{ spawner: "Walls_GEN_VARIABLE", candidate: "BP_WallSet" }]);
});

test("categoryOf : la porte de sortie est l'acteur Escape, quel que soit le nommage du royaume", async () => {
  const { categoryOf } = await import("./build-plan.mjs");
  assert.equal(categoryOf("BP_MTR_Escape_01_C"), "exitGate");
  assert.equal(categoryOf("BP_FRM_Escape01_C"), "exitGate");
  assert.equal(categoryOf("BP_TL_Bd_Escape181_C"), null);
  assert.equal(categoryOf("BP_TL_St_1x2_Escape26_C"), null);
  assert.equal(categoryOf("BP_EscapeBlocker_C"), null);
  assert.equal(categoryOf("BP_UBA_GlowingPlant_Escape01_C"), null);
  assert.equal(categoryOf("BP_Wrm_Escape01_C"), "exitGate");
  assert.equal(categoryOf("BP_Escape01_C"), "exitGate");
  assert.equal(categoryOf("BP_ST_Basement_C"), "basement");
  assert.equal(categoryOf("BP_ST_ECL_Basement_02_C"), "basement");
  assert.equal(categoryOf("BP_ST_Slaugtherhouse_BasementCover_C"), null);
  assert.equal(categoryOf("BP_FAR_ExitGate_01_C"), null);
});
