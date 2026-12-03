using System.Collections.Concurrent;
using CUE4Parse.FileProvider;
using CUE4Parse.FileProvider.Objects;
using CUE4Parse.UE4.Assets;
using CUE4Parse.UE4.Versions;

namespace DbdExtractor;

/// <summary>
/// File provider that keeps every loaded package in memory (read-only, process lifetime). Used by export-plan:
/// the procedural generator reads the same tile Blueprints for every seed, and CUE4Parse re-reads them from the
/// archives on every access otherwise (~3.6 s per seed instead of a few milliseconds).
/// </summary>
public sealed class CachingFileProvider(string directory, SearchOption searchOption, VersionContainer versions, StringComparer comparer)
    : DefaultFileProvider(directory, searchOption, versions, comparer)
{
    readonly ConcurrentDictionary<GameFile, IPackage> packages = new(ReferenceEqualityComparer.Instance);

    public override IPackage LoadPackage(GameFile file) => packages.GetOrAdd(file, base.LoadPackage);
}
