using System.Numerics;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse_Conversion;
using CUE4Parse_Conversion.Dto;
using CUE4Parse_Conversion.Options;
using CUE4Parse_Conversion.Textures;
using Newtonsoft.Json;

namespace DbdExtractor;

/// <summary>
/// Colours of the 2D plan (export-plan). Read-only. For each visible static mesh, a simplified render geometry
/// (the first LOD under <see cref="MaxTriangles"/> triangles) with its sections, and for each material a single
/// average colour: the mean of the smallest mip of its base colour texture (alpha-weighted, averaged in linear
/// space), multiplied by its base colour tint. No texture, no UV and no render mesh at full detail leaves this
/// tool: the plan only keeps one flat colour per material.
/// </summary>
internal sealed class PlanColors
{
    const int MaxTriangles = 3000;
    const int SampleMip = 16;

    readonly ExportSessionCache cache = new();
    readonly ExportOptions options = new();
    public readonly Dictionary<string, RenderMesh?> Meshes = new(StringComparer.Ordinal);
    public readonly Dictionary<string, byte[]?> Materials = new(StringComparer.Ordinal);
    public int Failures;

    internal sealed record RenderMesh(float[] Positions, uint[] Indices, int[] Sections, string?[] SlotMaterials);

    /// <summary>Material path per material slot of a mesh component (component overrides, then the mesh's own).</summary>
    public string?[]? ComponentMaterials(string meshPath, MeshComponentDto component)
    {
        var mesh = Mesh(meshPath, component.MeshPtr);
        if (mesh == null) return null;
        var result = new string?[mesh.SlotMaterials.Length];
        for (var slot = 0; slot < result.Length; slot++)
        {
            var overridden = slot < component.OverrideMaterials.Length ? component.OverrideMaterials[slot] : null;
            result[slot] = overridden is { IsNull: false } ? Material(overridden) : mesh.SlotMaterials[slot];
        }
        return result;
    }

    RenderMesh? Mesh(string path, FPackageIndex pointer)
    {
        if (Meshes.TryGetValue(path, out var cached)) return cached;
        RenderMesh? result = null;
        try
        {
            if (pointer.TryLoad<UStaticMesh>(out var mesh) && mesh.RenderData?.LODs is { Length: > 0 } lods)
            {
                var lod = lods.FirstOrDefault(item => item.Sections.Sum(section => section.NumTriangles) <= MaxTriangles) ?? lods[^1];
                if (lod.PositionVertexBuffer?.Verts is { } verts && lod.IndexBuffer?.Buffer is { } indices)
                {
                    var positions = new float[verts.Length * 3];
                    for (var index = 0; index < verts.Length; index++)
                    {
                        positions[index * 3] = verts[index].X;
                        positions[index * 3 + 1] = verts[index].Y;
                        positions[index * 3 + 2] = verts[index].Z;
                    }
                    var sections = lod.Sections.SelectMany(section => new[] { section.FirstIndex, section.NumTriangles, section.MaterialIndex }).ToArray();
                    var slots = mesh.StaticMaterials.Select(material => material.MaterialInterface is { IsNull: false } pointerToMaterial ? Material(pointerToMaterial) : null).ToArray();
                    result = new RenderMesh(positions, indices, sections, slots);
                }
            }
        }
        catch (Exception error)
        {
            Failures++;
            Console.Error.WriteLine($"warning: render mesh {path}: {error.Message}");
        }
        return Meshes[path] = result;
    }

    string? Material(FPackageIndex pointer)
    {
        var path = pointer.ResolvedObject?.GetPathName();
        if (path == null) return null;
        if (Materials.ContainsKey(path)) return path;
        byte[]? color = null;
        try
        {
            if (pointer.TryLoad<UMaterialInterface>(out var material)) color = Average(cache.ResolveMaterial(material, EMaterialDepth.AllLayersNoRef));
        }
        catch (Exception error)
        {
            Failures++;
            Console.Error.WriteLine($"warning: material {path}: {error.Message}");
        }
        Materials[path] = color;
        return path;
    }

    static float ToLinear(float value) => value <= 0.04045f ? value / 12.92f : MathF.Pow((value + 0.055f) / 1.055f, 2.4f);
    static float ToSrgb(float value) => value <= 0.0031308f ? value * 12.92f : 1.055f * MathF.Pow(value, 1 / 2.4f) - 0.055f;

    /// <summary>Average colour (sRGB bytes) of a material, or null when it has no base colour (or is see-through).</summary>
    byte[]? Average(PbrMaterialDto material)
    {
        if (material.BlendMode is EBlendMode.BLEND_Translucent or EBlendMode.BLEND_Additive or EBlendMode.BLEND_Modulate) return null;
        var source = material;
        while (source.BaseColorTexture == null && source.Parent != null) source = source.Parent;
        var tint = new Vector3(material.BaseColor.X, material.BaseColor.Y, material.BaseColor.Z);
        Vector3 linear;
        if (source.BaseColorTexture is { } texture)
        {
            using var bitmap = texture.Decode(SampleMip, options)?.ToSkBitmap();
            if (bitmap == null) return null;
            var sum = Vector3.Zero;
            float weight = 0;
            for (var y = 0; y < bitmap.Height; y++)
            {
                for (var x = 0; x < bitmap.Width; x++)
                {
                    var pixel = bitmap.GetPixel(x, y);
                    // Masked materials (leaves, fences): only the opaque part counts.
                    var alpha = material.UseOpacity ? pixel.Alpha / 255f : 1;
                    sum += alpha * new Vector3(ToLinear(pixel.Red / 255f), ToLinear(pixel.Green / 255f), ToLinear(pixel.Blue / 255f));
                    weight += alpha;
                }
            }
            if (weight <= 0) return null;
            linear = sum / weight * tint;
        }
        else
        {
            // A plain white default says nothing about the surface.
            if (tint == Vector3.One) return null;
            linear = tint;
        }
        return [Byte(linear.X), Byte(linear.Y), Byte(linear.Z)];
        static byte Byte(float value) => (byte)Math.Clamp(MathF.Round(ToSrgb(Math.Clamp(value, 0, 1)) * 255), 0, 255);
    }

    public void Write(JsonWriter json)
    {
        json.WritePropertyName("renders");
        json.WriteStartObject();
        foreach (var (path, mesh) in Meshes.OrderBy(entry => entry.Key, StringComparer.Ordinal))
        {
            if (mesh == null) continue;
            json.WritePropertyName(path);
            json.WriteStartObject();
            json.WritePropertyName("positions");
            CollisionCommands.WriteFloats(json, mesh.Positions.Select(value => MathF.Round(value, 1)));
            json.WritePropertyName("indices");
            json.WriteStartArray();
            foreach (var index in mesh.Indices) json.WriteValue(index);
            json.WriteEndArray();
            json.WritePropertyName("sections");
            json.WriteStartArray();
            foreach (var value in mesh.Sections) json.WriteValue(value);
            json.WriteEndArray();
            json.WriteEndObject();
        }
        json.WriteEndObject();
        json.WritePropertyName("materials");
        json.WriteStartObject();
        foreach (var (path, color) in Materials.OrderBy(entry => entry.Key, StringComparer.Ordinal))
        {
            json.WritePropertyName(path);
            if (color == null) { json.WriteNull(); continue; }
            json.WriteStartArray();
            foreach (var channel in color) json.WriteValue(channel);
            json.WriteEndArray();
        }
        json.WriteEndObject();
    }
}
