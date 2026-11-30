using System.Text.Json;
using System.Text.RegularExpressions;

namespace DbdExtractor;

/// <summary>
/// Resolves every external input of the extractor (game folder, mappings, AES key, native libraries).
/// Nothing here writes to the game folder: all paths are only opened for reading.
/// </summary>
public sealed record ExtractorConfig(
    string GameRoot,
    string PaksDirectory,
    string MappingsPath,
    string AesKey,
    string? OodlePath,
    string? ZlibPath,
    GameBuildInfo Build)
{
    public const string DefaultGameRoot = @"T:\Programme_File\DeadByDaylight";

    public static ExtractorConfig Resolve(IReadOnlyDictionary<string, string> options)
    {
        var gameRoot = options.GetValueOrDefault("game") ?? Environment.GetEnvironmentVariable("DBD_GAME_DIR") ?? DefaultGameRoot;
        if (!Directory.Exists(gameRoot)) throw new ExtractorException($"Game folder not found: {gameRoot}");
        var paks = Path.Combine(gameRoot, "DeadByDaylight", "Content", "Paks");
        if (!Directory.Exists(paks)) throw new ExtractorException($"Paks folder not found: {paks}");

        var fmodelData = options.GetValueOrDefault("fmodel-data") ?? Environment.GetEnvironmentVariable("FMODEL_DATA_DIR");
        var mappings = options.GetValueOrDefault("mappings") ?? Environment.GetEnvironmentVariable("DBD_MAPPINGS")
            ?? FindNewestMappings(fmodelData)
            ?? throw new ExtractorException("No .usmap mappings found. Pass --mappings <file.usmap> or set DBD_MAPPINGS.");
        if (!File.Exists(mappings)) throw new ExtractorException($"Mappings file not found: {mappings}");

        var aes = options.GetValueOrDefault("aes") ?? Environment.GetEnvironmentVariable("DBD_AES_KEY") ?? ReadAesFromFModelSettings(gameRoot)
            ?? throw new ExtractorException("No AES key. Set DBD_AES_KEY or configure the game in FModel first.");
        if (!Regex.IsMatch(aes, "^0x[0-9A-Fa-f]{64}$")) throw new ExtractorException("AES key must look like 0x followed by 64 hex characters.");

        string? Native(string name) => fmodelData is null ? null : File.Exists(Path.Combine(fmodelData, name)) ? Path.Combine(fmodelData, name) : null;
        return new ExtractorConfig(gameRoot, paks, Path.GetFullPath(mappings), aes, Native("oodle-data-shared.dll"), Native("zlib-ng2.dll"), GameBuildInfo.Read(gameRoot));
    }

    static string? FindNewestMappings(string? fmodelData)
    {
        if (fmodelData is null) return null;
        var folder = Path.Combine(fmodelData, "mappings");
        if (!Directory.Exists(folder)) return null;
        return Directory.EnumerateFiles(folder, "*.usmap").OrderByDescending(File.GetLastWriteTimeUtc).FirstOrDefault();
    }

    /// <summary>Reads the key the user already configured in FModel, so it never has to be stored in the repository.</summary>
    static string? ReadAesFromFModelSettings(string gameRoot)
    {
        var settings = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FModel", "AppSettings.json");
        if (!File.Exists(settings)) return null;
        using var document = JsonDocument.Parse(File.ReadAllText(settings));
        if (!document.RootElement.TryGetProperty("PerDirectory", out var perDirectory)) return null;
        foreach (var entry in perDirectory.EnumerateObject())
        {
            if (!string.Equals(Path.GetFullPath(entry.Name).TrimEnd('\\'), Path.GetFullPath(gameRoot).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
            if (entry.Value.TryGetProperty("AesKeys", out var keys) && keys.TryGetProperty("mainKey", out var key)) return key.GetString();
        }
        return null;
    }
}

/// <summary>Installed build, read from the Epic Games launcher manifest (read-only).</summary>
public sealed record GameBuildInfo(string? VersionString, string? Version, string? Changelist, string? Branch, string Source)
{
    static readonly Regex VersionPattern = new(@"^DBD_(?<branch>[A-Za-z0-9]+)_(?<kind>[A-Z]+)_.*?_(?<cl>\d{6,})_(?<version>\d+\.\d+\.\d+)(?:\.\d+)?$");

    public static GameBuildInfo Read(string gameRoot)
    {
        var manifests = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Epic", "EpicGamesLauncher", "Data", "Manifests");
        if (Directory.Exists(manifests))
        {
            foreach (var item in Directory.EnumerateFiles(manifests, "*.item"))
            {
                try
                {
                    using var document = JsonDocument.Parse(File.ReadAllText(item));
                    var root = document.RootElement;
                    var location = root.TryGetProperty("InstallLocation", out var l) ? l.GetString() : null;
                    if (location is null || !string.Equals(Path.GetFullPath(location).TrimEnd('\\'), Path.GetFullPath(gameRoot).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                    var versionString = root.TryGetProperty("AppVersionString", out var v) ? v.GetString() : null;
                    return FromVersionString(versionString, "epic-manifest");
                }
                catch (JsonException) { /* unrelated or corrupt manifest: ignore */ }
            }
        }
        return new GameBuildInfo(null, null, null, null, "unknown");
    }

    public static GameBuildInfo FromVersionString(string? versionString, string source)
    {
        var match = versionString is null ? Match.Empty : VersionPattern.Match(versionString);
        return match.Success
            ? new GameBuildInfo(versionString, match.Groups["version"].Value, match.Groups["cl"].Value, $"{match.Groups["branch"].Value}_{match.Groups["kind"].Value}", source)
            : new GameBuildInfo(versionString, null, null, null, source);
    }
}

public sealed class ExtractorException(string message) : Exception(message);
