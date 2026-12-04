using System.Diagnostics;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Paper2D;
using CUE4Parse.UE4.Assets.Objects;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.Engine;
using CUE4Parse.UE4.Objects.PhysicsEngine;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse_Conversion.Dto;
using CUE4Parse_Conversion.Dto.Custom.DBD;
using Newtonsoft.Json;

namespace DbdExtractor;

/// <summary>
/// export-collision --package &lt;tiled map&gt; --seed n --out file.json
///
/// Read-only. Assembles the same layout as export-map (CUE4Parse's DeadByDaylightMapDto for that seed) and writes,
/// for every primitive component of the generated map, what the game uses for movement and traces:
///   - static meshes: the mesh's body setup (simple shapes: boxes, spheres, capsules, convex hulls, and the
///     CollisionTraceFlag telling whether the render mesh is used as collision),
///   - shape components (box, sphere, capsule), which the visual export ignores (invisible walls, blockers),
///   - the component's collision settings (profile, enabled state, object type, per-channel overrides), merged
///     from the component, its archetypes and the C++ class defaults,
///   - visibility (hidden components are kept: collision does not depend on rendering).
/// Transforms are world transforms composed like the engine does (FTransform), in Unreal units (cm, Z up,
/// left-handed). Prim paths use the same names as the USD world so both exports can be joined.
/// </summary>
public static class CollisionCommands
{
    public static int ExportCollision(DefaultFileProvider provider, ExtractorConfig config, IReadOnlyDictionary<string, string> options)
    {
        var package = options.GetValueOrDefault("package") ?? throw new ExtractorException("--package is required.");
        var output = Path.GetFullPath(options.GetValueOrDefault("out") ?? throw new ExtractorException("--out is required."));
        var seed = int.Parse(options.GetValueOrDefault("seed") ?? "1");
        var map = provider.LoadPackage(package).GetExports().OfType<UPaperTileMap>().FirstOrDefault()
            ?? throw new ExtractorException($"No UPaperTileMap in {package}.");

        var timer = Stopwatch.StartNew();
        using var scene = new DeadByDaylightMapDto(map, seed);
        var walker = new Walker(provider);
        var rootPath = "/" + Sanitize(scene.Name);
        foreach (var actor in scene.Actors) walker.WalkActor(actor, FTransform.Identity, rootPath, true);

        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        using (var stream = new StreamWriter(output))
        using (var json = new JsonTextWriter(stream) { Formatting = Formatting.None })
        {
            json.WriteStartObject();
            Prop(json, "build", config.Build);
            Prop(json, "package", package);
            Prop(json, "seed", seed);
            Prop(json, "units", "cm, Unreal frame (X forward, Y right, Z up); matrices row-major, row vectors (p' = p * M)");
            json.WritePropertyName("meshes");
            json.WriteStartObject();
            foreach (var (path, mesh) in walker.Meshes.OrderBy(entry => entry.Key, StringComparer.Ordinal))
            {
                json.WritePropertyName(path);
                mesh.Write(json);
            }
            json.WriteEndObject();
            json.WritePropertyName("components");
            json.WriteStartArray();
            foreach (var component in walker.Components) component.Write(json);
            json.WriteEndArray();
            json.WritePropertyName("stats");
            json.WriteStartObject();
            Prop(json, "components", walker.Components.Count);
            Prop(json, "meshes", walker.Meshes.Count);
            Prop(json, "unresolved", walker.Unresolved);
            Prop(json, "seconds", Math.Round(timer.Elapsed.TotalSeconds, 1));
            json.WriteEndObject();
            json.WriteEndObject();
        }
        Console.Error.WriteLine($"{package} seed {seed}: {walker.Components.Count} collision components, {walker.Meshes.Count} meshes, {walker.Unresolved} unresolved in {timer.Elapsed.TotalSeconds:0.0}s -> {output}");
        return 0;
    }

    static void Prop(JsonWriter json, string name, object? value)
    {
        json.WritePropertyName(name);
        if (value is null or string or bool or int or float or double or long) json.WriteValue(value);
        else Newtonsoft.Json.Linq.JToken.FromObject(value).WriteTo(json);
    }

    /// <summary>Same rule as the USD writer (letters, digits and '_'; leading digit prefixed).</summary>
    internal static string Sanitize(string name)
    {
        if (name.Length == 0) return "_unnamed";
        var chars = name.Select(c => char.IsAsciiLetterOrDigit(c) || c == '_' ? c : '_').ToArray();
        var text = new string(chars);
        return char.IsAsciiDigit(text[0]) ? "_" + text : text;
    }

    internal sealed class Walker(DefaultFileProvider provider)
    {
        public readonly Dictionary<string, MeshCollision> Meshes = new(StringComparer.Ordinal);
        public readonly List<ComponentCollision> Components = [];
        public int Unresolved;
        /// <summary>When set (export-plan), the render geometry and material colours of the static meshes are read too.</summary>
        public PlanColors? Colors;
        readonly Dictionary<string, List<UBlueprintGeneratedClass>> chains = new(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<(string, string), UObject?> components = [];

        public void WalkActor(ActorDto actor, FTransform parent, string parentPath, bool visible)
        {
            var path = parentPath + "/" + Sanitize(actor.Name);
            if (actor.RootComponent is { } root) WalkComponent(root, actor, parent, path, visible && actor.IsVisible);
        }

        /// <summary>Collision of one component only (no children, no attached actors), for callers that walk the tree themselves.</summary>
        public void EmitOne(SceneComponentDto component, ActorDto owner, FTransform world, string path, bool visible) => Emit(component, owner, world, path, visible);

        void WalkComponent(SceneComponentDto component, ActorDto owner, FTransform parent, string parentPath, bool visible)
        {
            var world = component.Transform * parent;
            var path = parentPath + "/" + Sanitize(component.Name);
            var shown = visible && component is not PrimitiveComponentDto { IsVisible: false };
            Emit(component, owner, world, path, shown);
            foreach (var child in component.Children) WalkComponent(child, owner, world, path, shown);
            foreach (var attached in component.AttachedActors) WalkActor(attached, world, path, shown);
        }

        void Emit(SceneComponentDto component, ActorDto owner, FTransform world, string path, bool visible)
        {
            if (component is SkinnedMeshComponentDto skinned)
            {
                // Skeletal meshes collide through the bodies of their physics asset, placed on the reference pose.
                var skeletalPath = MeshPath(skinned.MeshPtr);
                if (skeletalPath == null) return;
                if (!Meshes.ContainsKey(skeletalPath)) Meshes[skeletalPath] = MeshCollision.ReadSkeletal(skinned.MeshPtr);
                var skeletalSource = Resolve(owner, component.Name);
                Components.Add(new ComponentCollision(path, "skeletal", skeletalSource?.ExportType ?? "SkeletalMeshComponent", visible, world)
                {
                    Mesh = skeletalPath,
                    Body = skeletalSource != null ? BodySettings.Read(skeletalSource, Meshes[skeletalPath]) : null,
                });
                return;
            }
            if (component is MeshComponentDto mesh)
            {
                var meshPath = MeshPath(mesh.MeshPtr);
                if (meshPath == null) return;
                if (!Meshes.ContainsKey(meshPath)) Meshes[meshPath] = MeshCollision.Read(mesh.MeshPtr);
                var source = Resolve(owner, component.Name);
                var kind = component switch
                {
                    InstancedStaticMeshComponentDto => "instances",
                    SplineMeshComponentDto => "spline",
                    _ => "mesh",
                };
                var entry = new ComponentCollision(path, kind, source?.ExportType ?? "StaticMeshComponent", visible, world) { Mesh = meshPath };
                if (component is InstancedStaticMeshComponentDto instanced) entry.Instances = instanced.Transforms.Select(transform => transform * world).ToArray();
                if (Colors != null && visible) entry.Materials = Colors.ComponentMaterials(meshPath, mesh);
                // Foliage instances are created from the foliage component, not from a component template.
                entry.Body = source != null ? BodySettings.Read(source, Meshes[meshPath]) : BodySettings.Foliage(Meshes[meshPath]);
                if (source == null && kind != "instances") Unresolved++;
                Components.Add(entry);
                return;
            }
            if (component.Name == "Placement") return;
            var shape = Resolve(owner, component.Name);
            if (shape == null) return;
            var type = shape.ExportType;
            float[]? size = type switch
            {
                "BoxComponent" => [.. Vector(shape.GetOrDefault("BoxExtent", new FVector(32, 32, 32)))],
                "SphereComponent" => [shape.GetOrDefault("SphereRadius", 32f)],
                "CapsuleComponent" => [shape.GetOrDefault("CapsuleRadius", 22f), shape.GetOrDefault("CapsuleHalfHeight", 44f)],
                _ => null,
            };
            if (size == null) return;
            Components.Add(new ComponentCollision(path, type switch { "BoxComponent" => "box", "SphereComponent" => "sphere", _ => "capsule" }, type, visible, world)
            {
                Size = size,
                Body = BodySettings.Read(shape, null),
            });
        }

        static string? MeshPath(FPackageIndex pointer) => pointer.ResolvedObject?.GetPathName();

        /// <summary>Finds the component object (template, inherited override or native subobject) by name in the owner's class chain.</summary>
        UObject? Resolve(ActorDto owner, string name)
        {
            if (components.TryGetValue((owner.Path, name), out var cached)) return cached;
            UObject? found = null;
            foreach (var blueprint in Chain(owner.Path))
            {
                var package = blueprint.Owner;
                if (package == null) continue;
                for (var index = 0; index < package.ExportMapLength && found == null; index++)
                {
                    var resolved = package.ResolvePackageIndex(new FPackageIndex(package, index + 1));
                    if (resolved?.Name.Text != name || resolved.Class?.Name.Text is not { } className || !className.Contains("Component", StringComparison.Ordinal)) continue;
                    try { found = resolved.Object?.Value; } catch { found = null; }
                }
                if (found != null) break;
            }
            components[(owner.Path, name)] = found;
            return found;
        }

        List<UBlueprintGeneratedClass> Chain(string packagePath)
        {
            if (chains.TryGetValue(packagePath, out var chain)) return chain;
            chain = [];
            try
            {
                var current = provider.LoadPackage(packagePath).GetExports().OfType<UBlueprintGeneratedClass>().FirstOrDefault();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                while (current != null && seen.Add(current.GetPathName()))
                {
                    chain.Add(current);
                    current = current.SuperStruct is { IsNull: false } super && super.TryLoad<UBlueprintGeneratedClass>(out var parent) ? parent : null;
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"warning: class chain of {packagePath}: {error.Message}");
            }
            return chains[packagePath] = chain;
        }
    }

    internal static IEnumerable<float> Vector(FVector vector) => [vector.X, vector.Y, vector.Z];

    internal static float[] Matrix(FTransform transform)
    {
        var m = transform.ToMatrixWithScale();
        return [m.M00, m.M01, m.M02, m.M03, m.M10, m.M11, m.M12, m.M13, m.M20, m.M21, m.M22, m.M23, m.M30, m.M31, m.M32, m.M33];
    }

    internal static void WriteFloats(JsonWriter json, IEnumerable<float> values)
    {
        json.WriteStartArray();
        foreach (var value in values) json.WriteValue(MathF.Round(value, 4));
        json.WriteEndArray();
    }

    internal sealed class ComponentCollision(string path, string kind, string type, bool visible, FTransform world)
    {
        public string? Mesh;
        public FTransform[]? Instances;
        public float[]? Size;
        public BodySettings? Body;
        /// <summary>Material path per material slot (export-plan colours), null entries for slots without material.</summary>
        public string?[]? Materials;

        public void Write(JsonWriter json)
        {
            json.WriteStartObject();
            Prop(json, "path", path);
            Prop(json, "kind", kind);
            Prop(json, "type", type);
            Prop(json, "visible", visible);
            if (Mesh != null) Prop(json, "mesh", Mesh);
            if (Materials != null)
            {
                json.WritePropertyName("materials");
                json.WriteStartArray();
                foreach (var material in Materials) json.WriteValue(material);
                json.WriteEndArray();
            }
            if (Size != null) { json.WritePropertyName("size"); WriteFloats(json, Size); }
            json.WritePropertyName("matrix");
            WriteFloats(json, Matrix(world));
            if (Instances != null)
            {
                json.WritePropertyName("instances");
                json.WriteStartArray();
                foreach (var instance in Instances) WriteFloats(json, Matrix(instance));
                json.WriteEndArray();
            }
            Body?.Write(json);
            json.WriteEndObject();
        }
    }

    /// <summary>Collision settings of a component. Missing fields fall back to the archetypes, then to the C++ class default.</summary>
    internal sealed class BodySettings
    {
        public string? Profile;
        public string? Enabled;
        public string? ObjectType;
        public readonly Dictionary<string, string> Responses = new(StringComparer.Ordinal);
        public string Origin = "component";

        public static BodySettings Read(UObject component, MeshCollision? mesh)
        {
            var settings = new BodySettings();
            var chain = new List<UObject>();
            for (var current = component; current != null && chain.Count < 8; current = Template(current)) chain.Add(current);
            // UStaticMeshComponent::bUseDefaultCollision: the mesh's own body instance applies.
            if (chain.Any(item => item.GetOrDefault("bUseDefaultCollision", false)) && mesh?.DefaultProfile != null)
            {
                settings.Profile = mesh.DefaultProfile;
                settings.Origin = "mesh-default";
                return settings;
            }
            foreach (var item in chain)
            {
                if (!item.TryGetValue(out FStructFallback body, "BodyInstance")) continue;
                settings.Profile ??= Text(body, "CollisionProfileName");
                settings.Enabled ??= Text(body, "CollisionEnabled");
                settings.ObjectType ??= Text(body, "ObjectType");
                if (body.TryGetValue(out FStructFallback responses, "CollisionResponses") && responses.TryGetValue(out FStructFallback[] array, "ResponseArray"))
                {
                    foreach (var response in array)
                    {
                        var channel = Text(response, "Channel");
                        var value = Text(response, "Response");
                        if (channel != null && value != null) settings.Responses.TryAdd(channel, value);
                    }
                }
            }
            if (settings.Profile == null)
            {
                // Engine constructors: UStaticMeshComponent → BlockAll, UShapeComponent → OverlapAllDynamic,
                // USkeletalMeshComponent → PhysicsActor (Engine/Source, UE4/UE5 alike).
                settings.Profile = component.ExportType switch
                {
                    "BoxComponent" or "SphereComponent" or "CapsuleComponent" => "OverlapAllDynamic",
                    "SkeletalMeshComponent" or "PoseableMeshComponent" => "PhysicsActor",
                    var other when !other.Contains("StaticMesh", StringComparison.Ordinal) && !other.Contains("SplineMesh", StringComparison.Ordinal) && !other.Contains("Foliage", StringComparison.Ordinal) => null,
                    _ => "BlockAll",
                };
                settings.Origin = settings.Profile == null ? "native-default-unknown" : "class-default";
            }
            return settings;
        }

        /// <summary>Foliage instances: no component template; the foliage type settings are not exported, so the mesh's default applies.</summary>
        public static BodySettings Foliage(MeshCollision mesh) => new() { Profile = mesh.DefaultProfile ?? "BlockAll", Origin = "foliage" };

        static UObject? Template(UObject item)
        {
            try { return item.Template?.Object?.Value; } catch { return null; }
        }

        static string? Text(FStructFallback fallback, string name)
        {
            try
            {
                if (fallback.TryGetValue(out FName value, name)) return value.Text;
            }
            catch { /* not an FName-typed property */ }
            try
            {
                if (fallback.TryGetValue(out string text, name)) return text;
            }
            catch { }
            return null;
        }

        public void Write(JsonWriter json)
        {
            json.WritePropertyName("collision");
            json.WriteStartObject();
            Prop(json, "profile", Profile);
            Prop(json, "origin", Origin);
            if (Enabled != null) Prop(json, "enabled", Enabled);
            if (ObjectType != null) Prop(json, "objectType", ObjectType);
            if (Responses.Count > 0)
            {
                json.WritePropertyName("responses");
                json.WriteStartObject();
                foreach (var (channel, response) in Responses) Prop(json, channel, response);
                json.WriteEndObject();
            }
            json.WriteEndObject();
        }
    }

    internal sealed class MeshCollision
    {
        /// <summary>Also reads the render triangles (LOD 0) of meshes whose collision is their render geometry (export-plan).</summary>
        public static bool IncludeRender;
        public float[]? RenderPositions;
        public uint[]? RenderIndices;
        public string TraceFlag = "CTF_UseDefault";
        public bool HasBodySetup;
        public string? DefaultProfile;
        public readonly List<(FKBoxElem Elem, FTransform Bone)> Boxes = [];
        public readonly List<(FKSphereElem Elem, FTransform Bone)> Spheres = [];
        public readonly List<(FKSphylElem Elem, FTransform Bone)> Sphyls = [];
        public readonly List<(FKConvexElem Elem, FTransform Bone)> Convex = [];
        public int Bodies;

        void Add(FKAggregateGeom geometry, FTransform bone)
        {
            Boxes.AddRange(geometry.BoxElems.Where(elem => elem.CollisionEnabled != ECollisionEnabled.NoCollision).Select(elem => (elem, bone)));
            Spheres.AddRange(geometry.SphereElems.Where(elem => elem.CollisionEnabled != ECollisionEnabled.NoCollision).Select(elem => (elem, bone)));
            Sphyls.AddRange(geometry.SphylElems.Where(elem => elem.CollisionEnabled != ECollisionEnabled.NoCollision).Select(elem => (elem, bone)));
            Convex.AddRange(geometry.ConvexElems.Where(elem => elem.CollisionEnabled != ECollisionEnabled.NoCollision).Select(elem => (elem, bone)));
        }

        /// <summary>Physics asset bodies of a skeletal mesh, in component space on the reference pose.</summary>
        public static MeshCollision ReadSkeletal(FPackageIndex mesh)
        {
            var result = new MeshCollision { TraceFlag = "PhysicsAsset" };
            try
            {
                if (!mesh.TryLoad<CUE4Parse.UE4.Assets.Exports.SkeletalMesh.USkeletalMesh>(out var skeletal)) return result;
                if (skeletal.PhysicsAsset is not { IsNull: false } physicsPtr || !physicsPtr.TryLoad<UPhysicsAsset>(out var physics)) return result;
                var bones = skeletal.ReferenceSkeleton.FinalRefBoneInfo;
                var pose = skeletal.ReferenceSkeleton.FinalRefBonePose;
                var componentSpace = new FTransform[pose.Length];
                for (var index = 0; index < pose.Length; index++)
                {
                    var parent = bones[index].ParentIndex;
                    componentSpace[index] = parent >= 0 && parent < index ? pose[index] * componentSpace[parent] : pose[index];
                }
                foreach (var bodyPtr in physics.SkeletalBodySetups)
                {
                    if (!bodyPtr.TryLoad<USkeletalBodySetup>(out var body) || body.AggGeom == null) continue;
                    var boneName = body.BoneName?.Text;
                    var boneIndex = Array.FindIndex(bones, bone => bone.Name.Text == boneName);
                    result.Add(body.AggGeom, boneIndex >= 0 ? componentSpace[boneIndex] : FTransform.Identity);
                    result.Bodies++;
                }
                result.HasBodySetup = result.Bodies > 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"warning: physics asset of {mesh.Name}: {error.Message}");
            }
            return result;
        }

        /// <summary>Reads the mesh's body setup without loading its render buffers (same approach as FProceduralEdgeLayout).</summary>
        public static MeshCollision Read(FPackageIndex mesh)
        {
            var result = new MeshCollision();
            if (mesh.ResolvedObject is not { } resolved) return result;
            var package = resolved.Package;
            for (var index = 0; index < package.ExportMapLength; index++)
            {
                var body = package.ResolvePackageIndex(new FPackageIndex(package, index + 1));
                if (body?.Class?.Name.Text != "BodySetup" || body.Outer?.ExportIndex != resolved.ExportIndex) continue;
                if (body.Object?.Value is not UBodySetup setup) break;
                result.HasBodySetup = true;
                result.TraceFlag = setup.CollisionTraceFlag.ToString();
                if (setup.AggGeom is { } geometry) result.Add(geometry, FTransform.Identity);
                if (IncludeRender && result.TraceFlag == "CTF_UseComplexAsSimple") result.ReadRender(mesh);
                try
                {
                    if (setup.TryGetValue(out FStructFallback instance, "DefaultInstance") && instance.TryGetValue(out FName profile, "CollisionProfileName")) result.DefaultProfile = profile.Text;
                }
                catch { /* typed struct: profile unavailable */ }
                break;
            }
            return result;
        }

        void ReadRender(FPackageIndex mesh)
        {
            try
            {
                if (!mesh.TryLoad<CUE4Parse.UE4.Assets.Exports.StaticMesh.UStaticMesh>(out var staticMesh)) return;
                var lod = staticMesh.RenderData?.LODs?.FirstOrDefault();
                if (lod?.PositionVertexBuffer?.Verts is not { } verts || lod.IndexBuffer?.Buffer is not { } indices) return;
                RenderPositions = verts.SelectMany(Vector).ToArray();
                RenderIndices = indices;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"warning: render triangles of {mesh.Name}: {error.Message}");
            }
        }

        public void Write(JsonWriter json)
        {
            json.WriteStartObject();
            Prop(json, "bodySetup", HasBodySetup);
            if (RenderPositions != null && RenderIndices != null)
            {
                json.WritePropertyName("render");
                json.WriteStartObject();
                json.WritePropertyName("positions");
                WriteFloats(json, RenderPositions);
                json.WritePropertyName("indices");
                json.WriteStartArray();
                foreach (var index in RenderIndices) json.WriteValue(index);
                json.WriteEndArray();
                json.WriteEndObject();
            }
            Prop(json, "traceFlag", TraceFlag);
            if (Bodies > 0) Prop(json, "bodies", Bodies);
            if (DefaultProfile != null) Prop(json, "defaultProfile", DefaultProfile);
            if (Boxes.Count > 0)
            {
                json.WritePropertyName("boxes");
                json.WriteStartArray();
                foreach (var (box, bone) in Boxes)
                {
                    json.WriteStartObject();
                    json.WritePropertyName("matrix");
                    WriteFloats(json, Matrix(new FTransform(box.Rotation.Quaternion(), box.Center, FVector.OneVector) * bone));
                    json.WritePropertyName("size");
                    WriteFloats(json, [box.X, box.Y, box.Z]);
                    json.WriteEndObject();
                }
                json.WriteEndArray();
            }
            if (Spheres.Count > 0)
            {
                json.WritePropertyName("spheres");
                json.WriteStartArray();
                foreach (var (sphere, bone) in Spheres)
                {
                    var center = bone.TransformPosition(sphere.Center);
                    WriteFloats(json, [center.X, center.Y, center.Z, sphere.Radius * MathF.Max(MathF.Abs(bone.Scale3D.X), MathF.Max(MathF.Abs(bone.Scale3D.Y), MathF.Abs(bone.Scale3D.Z)))]);
                }
                json.WriteEndArray();
            }
            if (Sphyls.Count > 0)
            {
                json.WritePropertyName("capsules");
                json.WriteStartArray();
                foreach (var (sphyl, bone) in Sphyls)
                {
                    json.WriteStartObject();
                    json.WritePropertyName("matrix");
                    WriteFloats(json, Matrix(new FTransform(sphyl.Rotation.Quaternion(), sphyl.Center, FVector.OneVector) * bone));
                    Prop(json, "radius", sphyl.Radius);
                    Prop(json, "length", sphyl.Length);
                    json.WriteEndObject();
                }
                json.WriteEndArray();
            }
            if (Convex.Count > 0)
            {
                json.WritePropertyName("convex");
                json.WriteStartArray();
                foreach (var (convex, bone) in Convex)
                {
                    json.WriteStartObject();
                    json.WritePropertyName("matrix");
                    var local = convex.Transform.Rotation.W == 0 && convex.Transform.Rotation.X == 0 && convex.Transform.Rotation.Y == 0 && convex.Transform.Rotation.Z == 0 ? FTransform.Identity : convex.Transform;
                    WriteFloats(json, Matrix(local * bone));
                    json.WritePropertyName("vertices");
                    WriteFloats(json, convex.VertexData.SelectMany(Vector));
                    if (convex.IndexData.Length > 0)
                    {
                        json.WritePropertyName("indices");
                        json.WriteStartArray();
                        foreach (var index in convex.IndexData) json.WriteValue(index);
                        json.WriteEndArray();
                    }
                    json.WriteEndObject();
                }
                json.WriteEndArray();
            }
            json.WriteEndObject();
        }
    }
}
