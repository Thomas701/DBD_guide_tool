using System.Diagnostics;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports.Paper2D;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion;
using CUE4Parse_Conversion.Exporters.Custom;
using CUE4Parse_Conversion.Options;
using Newtonsoft.Json;

namespace DbdExtractor;

/// <summary>
/// Map-related commands. Everything is read-only on the game side; outputs go to the folder given by --out.
///
///   localize   --lang fr --keys keys.json --out strings.json
///       keys.json: ["Namespace::Key", ...]  →  { "Namespace::Key": "texte localisé" }
///   export-map --package DeadByDaylight/Content/ProceduralLevelGeneration/TiledMaps/Completed/01-Industrial/Ind_CoalTower
///              --seed 1 --out .data/maps/raw/Ind_CoalTower/seed-1 [--textures png|webp]
///       Assembles the tiled map with CUE4Parse's DeadByDaylightMapExporter for that seed and writes the
///       USD world, the referenced meshes, materials and textures (same format as FModel's USD export).
/// </summary>
public static class MapCommands
{
    public static int Localize(DefaultFileProvider provider, IReadOnlyDictionary<string, string> options)
    {
        var output = options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required.");
        var keysFile = options.GetValueOrDefault("keys") ?? throw new ExtractorException("--keys is required.");
        var language = (options.GetValueOrDefault("lang") ?? "fr").ToLowerInvariant() switch
        {
            "fr" => ELanguage.French,
            "en" => ELanguage.English,
            var other => throw new ExtractorException($"Unsupported language '{other}'."),
        };
        var loaded = provider.LoadLocalization(language, CancellationToken.None);
        var keys = JsonConvert.DeserializeObject<string[]>(File.ReadAllText(keysFile)) ?? [];
        var result = new SortedDictionary<string, string?>(StringComparer.Ordinal);
        foreach (var entry in keys)
        {
            var separator = entry.IndexOf("::", StringComparison.Ordinal);
            if (separator < 0) throw new ExtractorException($"Key must look like Namespace::Key: {entry}");
            var text = provider.GetLocalizedString(entry[..separator], entry[(separator + 2)..], null!);
            result[entry] = string.IsNullOrEmpty(text) ? null : text;
        }
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
        File.WriteAllText(output, JsonConvert.SerializeObject(result, Formatting.Indented));
        Console.Error.WriteLine($"{loaded} localized strings loaded ({language}); {result.Count(pair => pair.Value != null)}/{keys.Length} keys resolved -> {output}");
        return 0;
    }

    public static int ExportMap(DefaultFileProvider provider, ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var package = options.GetValueOrDefault("package") ?? throw new ExtractorException("--package is required.");
        var output = Path.GetFullPath(options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required."));
        var seed = int.Parse(options.GetValueOrDefault("seed") ?? "1");
        var textures = (options.GetValueOrDefault("textures") ?? "png").ToLowerInvariant() == "webp" ? ETextureFormat.Webp : ETextureFormat.Png;

        var map = provider.LoadPackage(package).GetExports().OfType<UPaperTileMap>().FirstOrDefault()
            ?? throw new ExtractorException($"No UPaperTileMap in {package}.");
        var timer = Stopwatch.StartNew();
        // Texture decoding is memory hungry: unbounded parallelism ran out of memory on large maps.
        var session = new ExportSession { MaxDegreeOfParallelism = int.Parse(options.GetValueOrDefault("parallel") ?? "4") };
        session.Add(new DeadByDaylightMapExporter(map, seed));
        var exportOptions = new ExportOptions(meshFormat: EMeshFormat.USD, meshQuality: EMeshQuality.Highest, textureFormat: textures);
        var results = session.RunAsync(output, exportOptions).GetAwaiter().GetResult();

        var summary = Summarise(results);
        // All seeds of a map share meshes, materials and textures: the world file is kept once per seed next to
        // the original, so its relative references stay valid ("<Map>.seed-<n>.usda").
        var mapName = package.Split('/').Last();
        var world = Directory.EnumerateFiles(output, mapName + ".usda", SearchOption.AllDirectories).FirstOrDefault()
            ?? throw new ExtractorException($"World file {mapName}.usda was not produced.");
        var seedWorld = Path.Combine(Path.GetDirectoryName(world)!, $"{mapName}.seed-{seed}.usda");
        File.Copy(world, seedWorld, overwrite: true);
        var report = new
        {
            build = config.Build,
            mappings = Path.GetFileName(config.MappingsPath),
            package,
            seed,
            map = new { map.MapWidth, map.MapHeight, map.TileWidth, map.TileHeight },
            textures = textures.ToString(),
            seconds = Math.Round(timer.Elapsed.TotalSeconds, 1),
            world = Path.GetRelativePath(output, seedWorld).Replace(Path.DirectorySeparatorChar, '/'),
            summary,
        };
        Directory.CreateDirectory(output);
        File.WriteAllText(Path.Combine(output, $"_export-map.seed-{seed}.json"), JsonConvert.SerializeObject(report, Formatting.Indented));
        Console.Error.WriteLine($"{package} seed {seed}: {JsonConvert.SerializeObject(summary)} in {report.seconds}s -> {output}");
        return 0;
    }

    /// <summary>
    /// export-assets --filter regex --out dir [--textures png|webp]: exports every texture/object of the matching
    /// packages through CUE4Parse's exporters (used for the map icons).
    /// </summary>
    public static int ExportAssets(DefaultFileProvider provider, IReadOnlyDictionary<string, string> options)
    {
        var output = Path.GetFullPath(options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required."));
        var filter = new System.Text.RegularExpressions.Regex(options.GetValueOrDefault("filter") ?? throw new ExtractorException("--filter is required."), System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        var textures = (options.GetValueOrDefault("textures") ?? "webp").ToLowerInvariant() == "png" ? ETextureFormat.Png : ETextureFormat.Webp;
        var session = new ExportSession { MaxDegreeOfParallelism = 4 };
        var count = 0;
        foreach (var path in provider.Files.Keys.Where(path => path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) && filter.IsMatch(path)).Order(StringComparer.Ordinal))
        {
            foreach (var export in provider.LoadPackage(path).GetExports().OfType<CUE4Parse.UE4.Assets.Exports.Texture.UTexture>()) { session.Add(export); count++; }
        }
        var results = session.RunAsync(output, new ExportOptions(textureFormat: textures)).GetAwaiter().GetResult();
        Console.Error.WriteLine($"{count} textures queued: {JsonConvert.SerializeObject(Summarise(results))} -> {output}");
        return 0;
    }

    /// <summary>ExportSession returns one result per exported object; the shape varies between versions, so it is summarised by reflection.</summary>
    static object Summarise(object? results)
    {
        if (results is not System.Collections.IEnumerable list) return new { raw = results?.ToString() };
        int ok = 0, failed = 0, files = 0;
        var errors = new List<string>();
        foreach (var item in list)
        {
            if (item is not ExportResult result) continue;
            if (result.Success) ok++; else { failed++; if (errors.Count < 50) errors.Add($"{result.ObjectPath}: {result.Error?.Message}"); }
            files += result.DiskFilePaths?.Count ?? 0;
        }
        return new { exportedObjects = ok, failedObjects = failed, files, errors };
    }
}
