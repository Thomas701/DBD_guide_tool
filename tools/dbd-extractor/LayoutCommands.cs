using System.Diagnostics;
using System.Text.RegularExpressions;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports.Paper2D;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse_Conversion.Dto;
using CUE4Parse_Conversion.Dto.Custom.DBD;
using Newtonsoft.Json;

namespace DbdExtractor;

/// <summary>
/// export-layout --package &lt;tiled map&gt; --seeds 1-30 --out layouts.json
///
/// Read-only, light: assembles the procedural layout of many seeds (same generator as export-map, through
/// CUE4Parse's DeadByDaylightMapDto) and keeps only what statistics need: tiles (name, cell, rotation) and the
/// gameplay actors (class, prim path, position). No mesh, material or texture is exported.
/// </summary>
public static class LayoutCommands
{
    static readonly Regex Gameplay = new(@"^(BP_Editor_Generator|BP_Generator\w*|GeneratorStandard\w*|ClosetStandard\w*|BP_Editor_Locker\w*|BP_Closet\w*|BP_Chest\w*|BP_Searchable\w*|BP_Hatch\w*|HatchStandard\w*|BP_Pallet\w*|BP_Bookshelf\w*|PalletStandard\w*|WindowStandard\w*|BP_Window\w*|BP_ST_Basement\w*|BP_SmallMeatLocker\w*|BP_MeatLocker\w*|MeatLocker\w*|BP_TotemBase\w*|BP_Totem\w*|BP_\w*ExitGate\w*|BP_\w*Escape_\w*|BP_Breakable\w*)_C$", RegexOptions.Compiled);

    public static int ExportLayout(DefaultFileProvider provider, ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var package = options.GetValueOrDefault("package") ?? throw new ExtractorException("--package is required.");
        var output = Path.GetFullPath(options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required."));
        var seeds = ParseSeeds(options.GetValueOrDefault("seeds") ?? "1-10");
        var map = provider.LoadPackage(package).GetExports().OfType<UPaperTileMap>().FirstOrDefault()
            ?? throw new ExtractorException($"No UPaperTileMap in {package}.");
        var timer = Stopwatch.StartNew();
        var layouts = new List<object>();
        foreach (var seed in seeds)
        {
            var seedTimer = Stopwatch.StartNew();
            using var scene = new DeadByDaylightMapDto(map, seed);
            var tiles = new List<object>();
            var actors = new List<object>();
            var root = "/" + CollisionCommands.Sanitize(scene.Name);
            foreach (var actor in scene.Actors) Walk(actor, FTransform.Identity, root, tiles, actors);
            layouts.Add(new { seed, seconds = Math.Round(seedTimer.Elapsed.TotalSeconds, 1), tiles, actors });
            Console.Error.WriteLine($"{package} seed {seed}: {tiles.Count} tiles, {actors.Count} gameplay actors in {seedTimer.Elapsed.TotalSeconds:0.0}s");
        }
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        File.WriteAllText(output, JsonConvert.SerializeObject(new { build = config.Build, package, units = "cm, Unreal frame (X forward, Y right, Z up)", seconds = Math.Round(timer.Elapsed.TotalSeconds, 1), layouts }));
        return 0;
    }

    static void Walk(ActorDto actor, FTransform parent, string parentPath, List<object> tiles, List<object> actors)
    {
        var path = parentPath + "/" + CollisionCommands.Sanitize(actor.Name);
        if (actor.RootComponent is not { } root) return;
        var world = root.Transform * parent;
        if (actor.Name.StartsWith("Tile_", StringComparison.Ordinal))
        {
            var rotation = world.Rotation.Rotator();
            tiles.Add(new { name = actor.Name, x = Math.Round(world.Translation.X), y = Math.Round(world.Translation.Y), yaw = Math.Round(rotation.Yaw) });
        }
        if (Gameplay.IsMatch(actor.Name))
        {
            actors.Add(new { cls = actor.Name, path, p = new[] { Math.Round(world.Translation.X), Math.Round(world.Translation.Y), Math.Round(world.Translation.Z) } });
            return; // components of a gameplay actor are not needed
        }
        WalkComponent(root, world, path, tiles, actors);
    }

    static void WalkComponent(SceneComponentDto component, FTransform world, string path, List<object> tiles, List<object> actors)
    {
        var here = path + "/" + CollisionCommands.Sanitize(component.Name);
        foreach (var child in component.Children) WalkComponent(child, child.Transform * world, here, tiles, actors);
        foreach (var attached in component.AttachedActors) Walk(attached, world, here, tiles, actors);
    }

    internal static IEnumerable<int> ParseSeeds(string text)
    {
        foreach (var part in text.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var range = part.Split('-');
            if (range.Length == 2) { for (var seed = int.Parse(range[0]); seed <= int.Parse(range[1]); seed++) yield return seed; }
            else yield return int.Parse(part);
        }
    }
}
