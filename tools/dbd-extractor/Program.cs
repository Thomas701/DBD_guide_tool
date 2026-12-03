using Serilog;
using System.Diagnostics;
using System.Text.RegularExpressions;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Versions;
using Newtonsoft.Json;

namespace DbdExtractor;

/// <summary>
/// Read-only command line front-end over CUE4Parse for Dead by Daylight.
///
///   info                         installed build, mappings and archive summary (JSON on stdout)
///   list    --out f [--filter r] every package path (optionally filtered by a regex)
///   export  --out d (--filter r | --paths-file f) [--max n]
///                                serialises matching packages to JSON (one file per package)
///
/// Common options: --game, --mappings, --aes, --fmodel-data (see ExtractorConfig).
/// </summary>
public static class Program
{
    public static int Main(string[] args)
    {
        if (args.Length == 0 || args[0] is "-h" or "--help") { PrintUsage(); return 0; }
        // CUE4Parse reports parsing problems through Serilog; without a logger they are silently dropped.
        Serilog.Log.Logger = new Serilog.LoggerConfiguration()
            .MinimumLevel.Is(Environment.GetEnvironmentVariable("DBD_EXTRACTOR_LOG") == "debug" ? Serilog.Events.LogEventLevel.Debug : Serilog.Events.LogEventLevel.Warning)
            .WriteTo.Console(standardErrorFromLevel: Serilog.Events.LogEventLevel.Verbose)
            .CreateLogger();
        try
        {
            var options = ParseOptions(args.Skip(1));
            var config = ExtractorConfig.Resolve(options);
            return args[0] switch
            {
                "info" => Info(config),
                "list" => List(config, options),
                "export" => Export(config, options),
                "types" => Types(config, options),
                "localize" => WithProvider(config, provider => MapCommands.Localize(provider, options)),
                "export-map" => WithProvider(config, provider => MapCommands.ExportMap(provider, config, options)),
                "export-assets" => WithProvider(config, provider => MapCommands.ExportAssets(provider, options)),
                "export-collision" => WithProvider(config, provider => CollisionCommands.ExportCollision(provider, config, options)),
                "export-layout" => WithProvider(config, provider => LayoutCommands.ExportLayout(provider, config, options)),
                "export-plan" => WithProvider(config, provider => PlanCommands.ExportPlan(provider, config, options), cache: true),
                _ => throw new ExtractorException($"Unknown command '{args[0]}'."),
            };
        }
        catch (ExtractorException error)
        {
            Console.Error.WriteLine($"error: {error.Message}");
            return 2;
        }
    }

    static int WithProvider(ExtractorConfig config, Func<DefaultFileProvider, int> action, bool cache = false)
    {
        using var provider = OpenProvider(config, cache);
        return action(provider);
    }

    static void PrintUsage() => Console.WriteLine("usage: dbd-extractor <info|list|export|types|localize|export-map> [--out path] [--filter regex] [--paths-file file] [--max n] [--game dir] [--mappings file] [--fmodel-data dir]");

    static Dictionary<string, string> ParseOptions(IEnumerable<string> args)
    {
        var options = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        using var cursor = args.GetEnumerator();
        while (cursor.MoveNext())
        {
            var name = cursor.Current;
            if (!name.StartsWith("--")) throw new ExtractorException($"Unexpected argument '{name}'.");
            if (!cursor.MoveNext()) throw new ExtractorException($"Missing value for {name}.");
            options[name[2..]] = cursor.Current;
        }
        return options;
    }

    static DefaultFileProvider OpenProvider(ExtractorConfig config, bool cache = false)
    {
        // Like FModel: unserialised properties fall back to the component template (e.g. the generator type of a
        // tile's TileSpawnPoint lives in TileBase01). Without it the map exporter places no generators or hooks.
        CUE4Parse.UE4.Assets.Exports.PropertyUtil.SearchPropertyInTemplate = true;
        if (config.OodlePath is not null) OodleHelper.Initialize(config.OodlePath);
        if (config.ZlibPath is not null) ZlibHelper.Initialize(config.ZlibPath);
        var versions = new VersionContainer(EGame.GAME_DeadByDaylight);
        var provider = cache
            ? new CachingFileProvider(config.PaksDirectory, SearchOption.TopDirectoryOnly, versions, StringComparer.OrdinalIgnoreCase)
            : new DefaultFileProvider(config.PaksDirectory, SearchOption.TopDirectoryOnly, versions, StringComparer.OrdinalIgnoreCase);
        provider.MappingsContainer = new FileUsmapTypeMappingsProvider(config.MappingsPath);
        provider.Initialize();
        provider.SubmitKey(new FGuid(), new FAesKey(config.AesKey));
        provider.PostMount();
        return provider;
    }

    static int Info(ExtractorConfig config)
    {
        using var provider = OpenProvider(config);
        var summary = new
        {
            build = config.Build,
            mappings = Path.GetFileName(config.MappingsPath),
            mountedArchives = provider.MountedVfs.Count,
            unmountedArchives = provider.UnloadedVfs.Count,
            files = provider.Files.Count,
            packages = provider.Files.Keys.Count(IsPackage),
        };
        Console.WriteLine(JsonConvert.SerializeObject(summary, Formatting.Indented));
        return 0;
    }

    static readonly string[] RawTextExtensions = [".ini", ".json", ".csv", ".txt"];
    static bool IsRawText(string path) => RawTextExtensions.Any(extension => path.EndsWith(extension, StringComparison.OrdinalIgnoreCase));

    static bool IsPackage(string path) =>path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) || path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase);

    static int List(ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var output = options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required.");
        var filter = options.TryGetValue("filter", out var pattern) ? new Regex(pattern, RegexOptions.IgnoreCase) : null;
        using var provider = OpenProvider(config);
        var paths = provider.Files.Keys.Where(path => filter?.IsMatch(path) ?? true).Order(StringComparer.OrdinalIgnoreCase).ToList();
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
        File.WriteAllLines(output, paths);
        Console.Error.WriteLine($"{paths.Count} paths written to {output}");
        return 0;
    }

    /// <summary>
    /// Dumps the reflected type names stored in the public .usmap mappings (structs/classes with their
    /// property names, and enums with their values). No game archive is read for this command.
    /// </summary>
    static int Types(ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var output = options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required.");
        var mappings = new FileUsmapTypeMappingsProvider(config.MappingsPath).MappingsForGame
            ?? throw new ExtractorException("Mappings could not be parsed.");
        var dump = new
        {
            mappings = Path.GetFileName(config.MappingsPath),
            types = mappings.Types.OrderBy(entry => entry.Key, StringComparer.Ordinal).ToDictionary(
                entry => entry.Key,
                entry => new { super = entry.Value.SuperType, properties = entry.Value.Properties.Values.Select(property => property.Name).ToArray() }),
            enums = mappings.Enums.OrderBy(entry => entry.Key, StringComparer.Ordinal).ToDictionary(entry => entry.Key, entry => entry.Value.Values.ToArray()),
        };
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
        File.WriteAllText(output, JsonConvert.SerializeObject(dump, Formatting.Indented));
        Console.Error.WriteLine($"{dump.types.Count} types, {dump.enums.Count} enums -> {output}");
        return 0;
    }

    static int Export(ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var outputRoot = options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required.");
        var max = options.TryGetValue("max", out var maxText) ? int.Parse(maxText) : int.MaxValue;
        using var provider = OpenProvider(config);

        IEnumerable<string> selection;
        if (options.TryGetValue("paths-file", out var pathsFile))
            selection = File.ReadAllLines(pathsFile).Select(line => line.Trim()).Where(line => line.Length > 0 && !line.StartsWith('#'));
        else if (options.TryGetValue("filter", out var pattern))
        {
            var filter = new Regex(pattern, RegexOptions.IgnoreCase);
            selection = provider.Files.Keys.Where(path => filter.IsMatch(path));
        }
        else throw new ExtractorException("export needs --filter or --paths-file.");

        var targets = selection.Where(path => IsPackage(path) || IsRawText(path)).Order(StringComparer.OrdinalIgnoreCase).Take(max).ToList();
        var failures = new List<object>();
        var timer = Stopwatch.StartNew();
        var exported = 0;
        Parallel.ForEach(targets, new ParallelOptions { MaxDegreeOfParallelism = Math.Max(1, Environment.ProcessorCount - 1) }, path =>
        {
            try
            {
                if (IsRawText(path))
                {
                    var rawTarget = Path.Combine(outputRoot, path.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(rawTarget)!);
                    File.WriteAllBytes(rawTarget, provider.Files[path].Read());
                    Interlocked.Increment(ref exported);
                    return;
                }
                var exports = provider.LoadPackage(path).GetExports().ToList();
                var json = JsonConvert.SerializeObject(exports, Formatting.Indented);
                var target = Path.Combine(outputRoot, Path.ChangeExtension(path, ".json").Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.WriteAllText(target, json);
                Interlocked.Increment(ref exported);
            }
            catch (Exception error)
            {
                lock (failures) failures.Add(new { path, error = error.GetType().Name, message = error.Message });
            }
        });

        var report = new { build = config.Build, mappings = Path.GetFileName(config.MappingsPath), requested = targets.Count, exported, failed = failures.Count, seconds = Math.Round(timer.Elapsed.TotalSeconds, 1), failures };
        Directory.CreateDirectory(outputRoot);
        File.WriteAllText(Path.Combine(outputRoot, "_export-report.json"), JsonConvert.SerializeObject(report, Formatting.Indented));
        Console.Error.WriteLine($"exported {exported}/{targets.Count} packages ({failures.Count} failures) in {report.seconds}s -> {outputRoot}");
        return failures.Count == 0 ? 0 : 1;
    }
}
