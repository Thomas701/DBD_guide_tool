using System.Diagnostics;
using CUE4Parse.FileProvider;
using CUE4Parse.GameTypes.DBD.Assets.Exports.Components;
using CUE4Parse.GameTypes.DBD.Objects.ProceduralMaps.Blueprints;
using CUE4Parse.GameTypes.DBD.Objects.ProceduralMaps.Layout;
using CUE4Parse.UE4.Assets.Exports.Component;
using CUE4Parse.UE4.Assets.Exports.Engine;
using CUE4Parse.UE4.Assets.Exports.Paper2D;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.Engine;
using CUE4Parse_Conversion.Dto;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DbdExtractor;

/// <summary>
/// export-plan --package &lt;tiled map&gt; --seeds 1-1000 --out plan-export.json [--collision true|false] [--colors true|false]
///
/// Read-only. Data of the 2D plan viewer:
///   - seeds: the procedural layout of every seed (CUE4Parse's FProceduralLevelLayout, regenerated from one map
///     definition: tiles with their cell, flags, transform, spawner activation and component variations;
///     landmark quadrants, basement and gameplay actors with their transform). No scene is built per seed.
///   - blueprints: every Blueprint these layouts can place, described once: its spawner slots (component name,
///     transform, child actors attached by default, actor spawned when a tile activates an empty spawner) and the
///     collision of its own components (not of its child actors), in its local frame.
///   - meshes: collision of the meshes (simple shapes, render triangles when the collision is the render mesh).
///   - renders, materials (unless --colors false): simplified render geometry of the visible static meshes and one
///     average colour per material (see <see cref="PlanColors"/>); components list their material per slot.
/// Expanding a seed (tile → slots → children…) gives the same actor tree as DeadByDaylightMapDto for that seed.
/// </summary>
public static class PlanCommands
{
    const string Suffix = USimpleConstructionScript.ComponentTemplateNameSuffix;

    public static int ExportPlan(DefaultFileProvider provider, ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var package = options.GetValueOrDefault("package") ?? throw new ExtractorException("--package is required.");
        var output = Path.GetFullPath(options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required."));
        var seeds = LayoutCommands.ParseSeeds(options.GetValueOrDefault("seeds") ?? "1-100").ToArray();
        var withCollision = options.GetValueOrDefault("collision") != "false";
        var withColors = withCollision && options.GetValueOrDefault("colors") != "false";
        var map = provider.LoadPackage(package).GetExports().OfType<UPaperTileMap>().FirstOrDefault()
            ?? throw new ExtractorException($"No UPaperTileMap in {package}.");

        var timer = Stopwatch.StartNew();
        CollisionCommands.MeshCollision.IncludeRender = true;
        var registry = new Registry(provider);
        var seedRecords = new List<JObject>();
        FProceduralLevelLayout? first = null;
        double definitionSeconds = 0;
        foreach (var seed in seeds)
        {
            var seedTimer = Stopwatch.StartNew();
            FProceduralLevelLayout layout;
            if (first == null)
            {
                layout = first = new FProceduralLevelLayout(map, seed);
                definitionSeconds = seedTimer.Elapsed.TotalSeconds;
            }
            else
            {
                layout = first.Regenerate(seed);
            }
            var record = new JObject
            {
                ["seed"] = seed,
                ["tiles"] = new JArray(layout.Placements.Select(placement => Tile(registry, placement, placement.Transform(layout.TileSize, layout.Width, layout.Height)))),
                ["quadrants"] = new JArray(layout.Quadrants.Select(actor => Actor(registry, actor, true))),
                ["basement"] = new JArray(layout.BasementActors.Select(actor => Actor(registry, actor, false))),
                ["gameplay"] = new JArray(layout.GameplayActors.Select(actor => Actor(registry, actor, false))),
            };
            record["ms"] = Math.Round(seedTimer.Elapsed.TotalMilliseconds, 1);
            seedRecords.Add(record);
        }
        var layoutSeconds = timer.Elapsed.TotalSeconds;

        var blueprintTimer = Stopwatch.StartNew();
        var walker = new CollisionCommands.Walker(provider) { Colors = withColors ? new PlanColors() : null };
        registry.DescribeAll(walker, withCollision);
        var blueprintSeconds = blueprintTimer.Elapsed.TotalSeconds;

        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        using (var stream = new StreamWriter(output))
        using (var json = new JsonTextWriter(stream) { Formatting = Formatting.None })
        {
            json.WriteStartObject();
            Write(json, "build", config.Build);
            Write(json, "package", package);
            Write(json, "units", "cm, Unreal frame (X forward, Y right, Z up); matrices row-major, row vectors (p' = p * M)");
            Write(json, "tileSize", new[] { first?.TileSize.X ?? 1600, first?.TileSize.Y ?? 1600 });
            Write(json, "width", first?.Width ?? 0);
            Write(json, "height", first?.Height ?? 0);
            json.WritePropertyName("seeds");
            json.WriteStartArray();
            foreach (var record in seedRecords) record.WriteTo(json);
            json.WriteEndArray();
            json.WritePropertyName("blueprints");
            json.WriteStartObject();
            foreach (var info in registry.All) { json.WritePropertyName(info.Key); info.Write(json, walker); }
            json.WriteEndObject();
            json.WritePropertyName("meshes");
            json.WriteStartObject();
            foreach (var (path, mesh) in walker.Meshes.OrderBy(entry => entry.Key, StringComparer.Ordinal)) { json.WritePropertyName(path); mesh.Write(json); }
            json.WriteEndObject();
            walker.Colors?.Write(json);
            json.WritePropertyName("stats");
            json.WriteStartObject();
            Write(json, "seeds", seedRecords.Count);
            Write(json, "blueprints", registry.All.Count);
            Write(json, "meshes", walker.Meshes.Count);
            if (walker.Colors != null)
            {
                Write(json, "materials", walker.Colors.Materials.Count);
                Write(json, "coloredMaterials", walker.Colors.Materials.Count(entry => entry.Value != null));
                Write(json, "colorFailures", walker.Colors.Failures);
            }
            Write(json, "definitionSeconds", Math.Round(definitionSeconds, 2));
            Write(json, "layoutSeconds", Math.Round(layoutSeconds, 2));
            Write(json, "blueprintSeconds", Math.Round(blueprintSeconds, 2));
            json.WriteEndObject();
            json.WriteEndObject();
        }
        Console.Error.WriteLine($"{package}: {seedRecords.Count} seeds in {layoutSeconds:0.0}s (definition {definitionSeconds:0.0}s), {registry.All.Count} blueprints in {blueprintSeconds:0.0}s -> {output}");
        return 0;
    }

    static void Write(JsonWriter json, string name, object? value)
    {
        json.WritePropertyName(name);
        JToken.FromObject(value ?? JValue.CreateNull()).WriteTo(json);
    }

    static JArray Matrix(FTransform transform) => new(CollisionCommands.Matrix(transform).Select(value => MathF.Round(value, 3)));

    internal static string Normalize(string name) => name.EndsWith(Suffix, StringComparison.Ordinal) ? name[..^Suffix.Length] : name;

    static JObject Tile(Registry registry, CUE4Parse.GameTypes.DBD.Objects.ProceduralMaps.Layout.Tiles.FProceduralTilePlacement placement, FTransform transform)
    {
        var record = new JObject
        {
            ["bp"] = registry.Key(placement.Tile.Blueprint, false, true),
            ["x"] = placement.X,
            ["y"] = placement.Y,
            ["flags"] = placement.Flags,
            ["m"] = Matrix(transform),
        };
        if (placement.SpawnerActivation is { Count: > 0 } activation) record["on"] = new JObject(activation.Select(entry => new JProperty(Normalize(entry.Key), entry.Value)));
        if (placement.ComponentVariations is { Count: > 0 } variations) record["var"] = new JObject(variations.Select(entry => new JProperty(Normalize(entry.Key), registry.Key(entry.Value, false, false))));
        return record;
    }

    static JObject Actor(Registry registry, FProceduralActorPlacement actor, bool withActivation)
    {
        var record = new JObject
        {
            ["name"] = actor.Name,
            ["bp"] = registry.Key(actor.Blueprint, true, false),
            ["m"] = Matrix(actor.Transform),
        };
        if (withActivation && actor.SpawnerActivation is { Count: > 0 } activation) record["on"] = new JObject(activation.Select(entry => new JProperty(Normalize(entry.Key), entry.Value)));
        return record;
    }

    sealed class Registry(DefaultFileProvider provider)
    {
        readonly Dictionary<string, BlueprintInfo> byKey = new(StringComparer.Ordinal);
        readonly Queue<BlueprintInfo> pending = new();
        public readonly List<BlueprintInfo> All = [];

        /// <summary>Key of a Blueprint placement: its class path, "#posed" when placed as a procedural actor with a preview pose.</summary>
        public string Key(UBlueprintGeneratedClass blueprint, bool placed, bool tile)
        {
            var path = blueprint.GetPathName();
            var posed = placed && FProceduralComponentReader.ReadPreviewTransforms(blueprint).Count > 0;
            var key = posed ? path + "#posed" : path;
            if (!byKey.TryGetValue(key, out var info))
            {
                info = new BlueprintInfo(key, blueprint, posed);
                byKey.Add(key, info);
                All.Add(info);
                pending.Enqueue(info);
            }
            info.IsTile |= tile;
            return key;
        }

        public string? KeyOfPackage(string packagePath)
        {
            try
            {
                var blueprint = provider.LoadPackage(packagePath).GetExports().OfType<UBlueprintGeneratedClass>().FirstOrDefault();
                return blueprint == null ? null : Key(blueprint, false, false);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"warning: blueprint {packagePath}: {error.Message}");
                return null;
            }
        }

        public void DescribeAll(CollisionCommands.Walker walker, bool withCollision)
        {
            while (pending.TryDequeue(out var info)) info.Describe(this, walker, withCollision);
        }
    }

    sealed record Child(string Key, FTransform Transform);

    sealed class Slot(string name, string type, FTransform transform)
    {
        public readonly string Name = name;
        public readonly string Type = type;
        public readonly FTransform Transform = transform;
        public readonly List<Child> Children = [];
        public string? Spawn;
    }

    sealed record SpawnPoint(string Name, string Kind, string Type, FTransform Transform, double Weight, bool Active);

    sealed class BlueprintInfo(string key, UBlueprintGeneratedClass blueprint, bool posed)
    {
        public readonly string Key = key;
        public bool IsTile;
        readonly List<Slot> slots = [];
        readonly List<SpawnPoint> points = [];
        int collisionStart;
        int collisionEnd;
        string? error;

        public void Describe(Registry registry, CollisionCommands.Walker walker, bool withCollision)
        {
            collisionStart = collisionEnd = walker.Components.Count;
            BlueprintActorDto? actor = null;
            try
            {
                actor = new BlueprintActorDto(blueprint);
                if (actor.RootComponent is not { } root) return;
                var named = new Dictionary<string, (string Name, string Type)>(StringComparer.Ordinal);
                foreach (var (name, component, transform) in FProceduralComponentReader.ReadNamedComponents<USceneComponent>(blueprint))
                {
                    named.TryAdd(component.Name, (Normalize(name), component.ExportType));
                    // Spawn points (potential locations): generators, survivor / killer starts, hooks, pallets…
                    if (component is UTileSpawnPoint tilePoint)
                        points.Add(new SpawnPoint(Normalize(name), "tile", tilePoint.TileSpawnPointType.ToString(), transform, tilePoint.Weight, true));
                    else if (component is UActorSpawner spawner)
                        points.Add(new SpawnPoint(Normalize(name), "actor", spawner.Type.ToString(), transform, spawner.Weight, spawner.ActivatedByDefault));
                }
                var pose = posed ? FProceduralComponentReader.ReadPreviewTransforms(blueprint) : [];
                var spawns = new Dictionary<string, string>(StringComparer.Ordinal);
                if (IsTile)
                {
                    foreach (var (name, spawner, _) in FProceduralComponentReader.ReadNamedComponents<UActorSpawner>(blueprint))
                    {
                        if (FActorSpawnerVisualization.GetBlueprint(spawner, true) is not { } spawned || spawned.GetPathName() == blueprint.GetPathName()) continue;
                        spawns.TryAdd(Normalize(name), registry.Key(spawned, false, false));
                    }
                }
                Walk(root, FTransform.Identity, "", true);

                void Walk(SceneComponentDto component, FTransform parent, string path, bool isRoot)
                {
                    if (IsEventMesh(component)) return;
                    var (name, type) = named.TryGetValue(component.Name, out var entry) ? entry : (Normalize(component.Name), component.GetType().Name);
                    var local = pose.TryGetValue(name, out var posedTransform) ? posedTransform : isRoot ? FTransform.Identity : component.Transform;
                    var world = local * parent;
                    var here = path + "/" + CollisionCommands.Sanitize(component.Name);
                    if (withCollision) walker.EmitOne(component, actor, world, here, true);
                    foreach (var child in component.Children) Walk(child, world, here, false);
                    var attached = component.AttachedActors.Where(item => item.RootComponent != null && !FActorSpawnerVisualization.IsEventAsset(item.Path) && !IsEventMesh(item.RootComponent)).ToList();
                    var isSpawner = type.Contains("Spawner", StringComparison.Ordinal);
                    if (attached.Count == 0 && !isSpawner && !spawns.ContainsKey(name)) return;
                    var slot = new Slot(name, type, world) { Spawn = spawns.GetValueOrDefault(name) };
                    foreach (var item in attached)
                    {
                        if (registry.KeyOfPackage(item.Path) is { } childKey) slot.Children.Add(new Child(childKey, item.RootComponent!.Transform * world));
                    }
                    slots.Add(slot);
                }
            }
            catch (Exception exception)
            {
                error = exception.Message;
                Console.Error.WriteLine($"warning: blueprint {Key}: {exception.Message}");
            }
            finally
            {
                collisionEnd = walker.Components.Count;
                actor?.Dispose();
            }
        }

        static bool IsEventMesh(SceneComponentDto? component) => component is MeshComponentDto mesh && FActorSpawnerVisualization.IsEventAsset(mesh.MeshPtr.ResolvedObject?.GetPathName());

        public void Write(JsonWriter json, CollisionCommands.Walker walker)
        {
            json.WriteStartObject();
            json.WritePropertyName("name"); json.WriteValue(blueprint.Name);
            if (posed) { json.WritePropertyName("posed"); json.WriteValue(true); }
            if (IsTile) { json.WritePropertyName("tile"); json.WriteValue(true); }
            if (error != null) { json.WritePropertyName("error"); json.WriteValue(error); }
            json.WritePropertyName("slots");
            json.WriteStartArray();
            foreach (var slot in slots)
            {
                json.WriteStartObject();
                json.WritePropertyName("name"); json.WriteValue(slot.Name);
                json.WritePropertyName("type"); json.WriteValue(slot.Type);
                json.WritePropertyName("m"); Matrix(slot.Transform).WriteTo(json);
                if (slot.Spawn != null) { json.WritePropertyName("spawn"); json.WriteValue(slot.Spawn); }
                if (slot.Children.Count > 0)
                {
                    json.WritePropertyName("children");
                    json.WriteStartArray();
                    foreach (var child in slot.Children)
                    {
                        json.WriteStartObject();
                        json.WritePropertyName("bp"); json.WriteValue(child.Key);
                        json.WritePropertyName("m"); Matrix(child.Transform).WriteTo(json);
                        json.WriteEndObject();
                    }
                    json.WriteEndArray();
                }
                json.WriteEndObject();
            }
            json.WriteEndArray();
            if (points.Count > 0)
            {
                json.WritePropertyName("points");
                json.WriteStartArray();
                foreach (var point in points)
                {
                    json.WriteStartObject();
                    json.WritePropertyName("name"); json.WriteValue(point.Name);
                    json.WritePropertyName("kind"); json.WriteValue(point.Kind);
                    json.WritePropertyName("type"); json.WriteValue(point.Type);
                    json.WritePropertyName("m"); Matrix(point.Transform).WriteTo(json);
                    if (point.Weight != 1) { json.WritePropertyName("weight"); json.WriteValue(Math.Round(point.Weight, 4)); }
                    if (!point.Active) { json.WritePropertyName("active"); json.WriteValue(false); }
                    json.WriteEndObject();
                }
                json.WriteEndArray();
            }
            json.WritePropertyName("collision");
            json.WriteStartArray();
            for (var index = collisionStart; index < collisionEnd; index++) walker.Components[index].Write(json);
            json.WriteEndArray();
            json.WriteEndObject();
        }
    }
}
