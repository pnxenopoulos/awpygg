using System.Numerics;
using System.Runtime.InteropServices;
using SteamDatabase.ValvePak;
using ValveResourceFormat;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.IO;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.Serialization.KeyValues;
using ValveKeyValue;
using Material = ValveResourceFormat.ResourceTypes.Material;

// This reader targets the static world in the installed CS2 Dust II package.
// All data stays in process memory, including GPU-compressed texture mips.
sealed class DustScene
{
    readonly List<MemoryStream> blocks = [];
    readonly List<object> textures = [];
    readonly Dictionary<string, int> textureIds = [];
    readonly List<object> materials = [];
    readonly Dictionary<string, int> materialIds = [];
    readonly HashSet<int> painted = [];
    readonly List<Batch> batches = [];
    readonly List<int> vertices = [], indices = [];
    readonly Probe[] probes;
    readonly Vector2 lightmapScale;
    int vertexCount, indexCount, textureBlock = -1;

    record Batch(int Material, int First, int Count, float[] Bounds, int Order, int Probe);

    // Dust II's probe volumes are axis-aligned. Their offsets and extents
    // are measured in voxels in the shared direct-shadow volume.
    sealed class Probe(EntityLump.Entity entity)
    {
        public readonly int Handshake = entity.GetInt32Property("handshake");
        public readonly int Level = entity.GetInt32Property("indoor_outdoor_level");
        public readonly Vector3 Min = entity.GetVector3Property("origin") + entity.GetVector3Property("box_mins");
        public readonly Vector3 Max = entity.GetVector3Property("origin") + entity.GetVector3Property("box_maxs");
        public readonly Vector3 Size = ReadXYZ(entity, "light_probe_size_");
        public readonly Vector3 Offset = ReadXYZ(entity, "light_probe_atlas_");
        static Vector3 ReadXYZ(EntityLump.Entity e, string key) => new(e.GetFloatProperty(key + "x"),
            e.GetFloatProperty(key + "y"), e.GetFloatProperty(key + "z"));
        public float[] Parameters() => [Min.X, Min.Y, Min.Z, 0, Max.X, Max.Y, Max.Z, 0,
            Size.X, Size.Y, Size.Z, 0, Offset.X, Offset.Y, Offset.Z, 0];
    }

    int ProbeIndex(int handshake, Vector3 center)
    {
        if (handshake != 0)
        {
            var match = Array.FindIndex(probes, p => p.Handshake == handshake);
            if (match >= 0) return match;
        }
        // The smallest indoor volume takes precedence. Distant scenery
        // outside the authored boxes uses the global outdoor probe.
        int index = Array.FindIndex(probes, p => Vector3.Clamp(center, p.Min, p.Max) == center);
        return index < 0 ? probes.Length - 1 : index;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    readonly record struct Vertex(Vector3 Position, Vector2 UV, uint Normal, uint Tangent,
        uint LightUV, uint Tint, uint Blend);

    public object Manifest { get; }
    public int BlockCount => blocks.Count;
    public ReadOnlyMemory<byte> Block(int i) => blocks[i].GetBuffer().AsMemory(0, (int)blocks[i].Length);

    public DustScene(string directory)
    {
        using var map = new Package();
        map.Read(Path.Combine(directory, "maps", "de_dust2.vpk"));
        using var pak = new Package();
        pak.Read(Path.Combine(directory, "pak01_dir.vpk"));
        using var level = new GameFileLoader(map, null);
        using var files = new GameFileLoader(pak, null);
        using var world = level.LoadFileCompiled("maps/de_dust2/world.vwrld");
        var data = (World)world!.DataBlock!;
        var lighting = data.GetWorldLightingInfo();
        if (lighting.GetInt32Property("m_nLightmapVersionNumber") != 8 ||
            lighting.GetInt32Property("m_nLightmapGameVersionNumber") != 2)
            throw new InvalidDataException("Expected Dust II lightmap format 8.2.");
        lightmapScale = data.GetLightmapUvScale();
        using var entities = level.LoadFileCompiled("maps/de_dust2/entities/default_ents.vents");
        var objects = ((EntityLump)entities!.DataBlock!).GetEntities();
        var volumes = objects.Where(o => o.GetStringProperty("classname") is "env_combined_light_probe_volume"
            or "env_light_probe_volume").ToArray();
        if (volumes.Length is 0 or > 64 || volumes.Any(v => v.GetVector3Property("angles") != Vector3.Zero ||
            v.GetVector3Property("scales") != Vector3.One)) throw new InvalidDataException("Unexpected Dust II probes.");
        probes = volumes.Select(v => new Probe(v)).OrderByDescending(p => p.Level)
            .ThenBy(p => p.Size.LengthSquared()).ToArray();
        var probeLight = AddTexture(level, volumes[0].GetStringProperty("lightprobetexture"), volume: true);
        var probeShadow = AddTexture(level, volumes[0].GetStringProperty("lightprobetexture_dlshd"), volume: true);
        var sun = objects.First(e => e.GetStringProperty("classname") == "light_environment");
        var skyEntity = objects.First(e => e.GetStringProperty("classname") == "env_sky");
        using var skyRes = files.LoadFileCompiled(skyEntity.GetStringProperty("skyname")!);
        var skyMaterial = (Material)skyRes!.DataBlock!;
        var sky = AddTexture(files, skyMaterial.TextureParams["g_tSkyTexture"]);
        var skyExposure = MathF.Pow(2, skyMaterial.FloatParams.GetValueOrDefault("g_flBrightnessExposureBias"));
        var angles = sun.GetVector3Property("angles") * (MathF.PI / 180);
        var color = sun.GetColor32Property("color");
        var direction = new Vector3(-MathF.Cos(angles.X) * MathF.Cos(angles.Y),
            -MathF.Cos(angles.X) * MathF.Sin(angles.Y), MathF.Sin(angles.X));
        var lightmaps = new[] { "irradiance", "directional_irradiance", "direct_light_shadows" }
            .Select(name => AddTexture(level, "maps/de_dust2/lightmaps/" + name + ".vtex", 8192, mipmaps: false)).ToArray();

        using var nodeResource = level.LoadFileCompiled("maps/de_dust2/worldnodes/n0.vwnod");
        var node = (WorldNode)nodeResource!.DataBlock!;
        foreach (var obj in node.SceneObjects.Concat(node.AggregateSceneObjects))
        {
            var name = obj.GetStringProperty("m_renderableModel");
            if (string.IsNullOrEmpty(name)) continue;
            using var resource = level.LoadFileCompiled(name);
            if (resource?.DataBlock is not Model model) throw new InvalidDataException(name);
            foreach (var (mesh, _, _) in model.GetEmbeddedMeshes()) AddMesh(mesh, obj, files);
        }

        if (indexCount == 0 || materials.Count == 0) throw new InvalidDataException("Empty Dust II world.");
        var draws = batches.OrderBy(b => b.Order).ThenBy(b => b.Material).ToArray();
        Manifest = new {
            version = 1, textures, materials, vertices, indices, vertexCount, indexCount, draws, lightmaps,
            sky, skyExposure, probeLight, probeShadow, probes = probes.Select(p => p.Parameters()).ToArray(),
            sizes = blocks.Select(b => b.Length).ToArray(),
            sun = new {
                direction = new[] { direction.X, direction.Y, direction.Z },
                color = new[] { color.X, color.Y, color.Z }, brightness = sun.GetFloatProperty("brightness"),
                channel = int.Parse(sun.GetStringProperty("bakedshadowindex")!),
            },
        };
        Console.WriteLine($"Dust II ready: {vertexCount:N0} vertices, {indexCount / 3:N0} triangles, " +
            $"{materials.Count} materials, {textures.Count} textures, {blocks.Sum(b => b.Length) / 1048576} MiB in memory.");
    }

    int Allocate(int size)
    {
        blocks.Add(new MemoryStream(size));
        return blocks.Count - 1;
    }

    void Append(List<int> ids, ReadOnlySpan<byte> bytes)
    {
        const int chunk = 8 << 20;
        if (ids.Count == 0 || blocks[ids[^1]].Length + bytes.Length > chunk)
            ids.Add(Allocate(Math.Max(chunk, bytes.Length)));
        blocks[ids[^1]].Write(bytes);
    }

    int AddTexture(GameFileLoader loader, string? path, int limit = 1024, bool volume = false, bool mipmaps = true)
    {
        if (string.IsNullOrEmpty(path)) return -1;
        if (textureIds.TryGetValue(path, out var id)) return id;
        using var resource = loader.LoadFileCompiled(path);
        if (resource?.DataBlock is not Texture tex || (tex.Depth != 1 && !volume))
            throw new InvalidDataException("Missing or unsupported texture: " + path);

        var format = tex.Format.ToString() switch {
            "DXT1" => "bc1-rgba-unorm", "DXT5" => "bc3-rgba-unorm",
            "ATI1N" => "bc4-r-unorm", "ATI2N" => "bc5-rg-unorm",
            "BC6H" => "bc6h-rgb-ufloat", "BC7" => "bc7-rgba-unorm",
            "RGBA8888" => "rgba8unorm",
            _ => throw new InvalidDataException($"Unsupported {tex.Format} in {path}"),
        };
        int mip = 0;
        while (mip + 1 < tex.NumMipLevels && Math.Max(tex.Width, tex.Height) >> mip > limit) mip++;
        var width = tex.Width >> mip;
        var height = tex.Height >> mip;
        var levels = new List<int>();
        int total = 0;
        for (int i = mip; i < tex.NumMipLevels; i++)
        {
            if (Math.Min(tex.Width, tex.Height) >> i < 4 && levels.Count > 0) break;
            var size = tex.CalculateBufferSizeForMipLevel((uint)i);
            total += size;
            levels.Add(size);
            if (!mipmaps || volume) break;
        }
        // Batch small images together to avoid hundreds of HTTP requests.
        if (textureBlock < 0 || blocks[textureBlock].Capacity - blocks[textureBlock].Length < total)
            textureBlock = Allocate(Math.Max(4 << 20, total));
        var block = textureBlock;
        var stream = blocks[block];
        var offset = (int)stream.Length;
        stream.SetLength(offset + total);
        int start = offset;
        for (int i = 0; i < levels.Count; i++)
        {
            tex.ReadTextureMipLevel(stream.GetBuffer().AsSpan(start, levels[i]), (uint)(mip + i));
            start += levels[i];
        }
        id = textures.Count;
        textureIds.Add(path, id);
        var layers = tex.Flags.HasFlag(VTexFlags.CUBE_TEXTURE) ? 6 : tex.Depth;
        textures.Add(new { width, height, format, levels, block, offset, layers });
        return id;
    }

    int AddMaterial(GameFileLoader files, string path)
    {
        if (materialIds.TryGetValue(path, out var id)) return id;
        if (path.StartsWith("materials/tools/", StringComparison.Ordinal)) return -1;
        using var res = files.LoadFileCompiled(path);
        if (res?.DataBlock is not Material mat) throw new InvalidDataException(path);
        if (mat.ShaderName is "csgo_effects.vfx" or "csgo_black_unlit.vfx") return -1;
        int Tex(string key, string? alternate = null) => AddTexture(files,
            mat.TextureParams.GetValueOrDefault(key) ??
            (alternate == null ? null : mat.TextureParams.GetValueOrDefault(alternate)));
        long Flag(string key) => mat.IntParams.GetValueOrDefault(key);
        float Scalar(string key, float fallback = 0) => mat.FloatParams.GetValueOrDefault(key, fallback);
        Vector4 Vec(string key) => mat.VectorParams.GetValueOrDefault(key, Vector4.One);
        var tint = Vec("g_vColorTint");
        var a = tint * Vec("g_vLayer1Tint");
        var b = tint * Vec("g_vLayer2Tint");
        var scale = Vec("g_vTexCoordScale2");
        var alpha = Flag("F_ALPHA_TEST") != 0 ? Scalar("g_flAlphaTestReference", .5f) : 0f;
        var overlay = Flag("F_OVERLAY") != 0 || mat.ShaderName == "csgo_static_overlay.vfx";
        var transparent = overlay || Flag("F_TRANSLUCENT") != 0;
        id = materials.Count;
        materialIds.Add(path, id);
        // The foliage shader uses COLOR0 for wind, not for albedo.
        if (mat.ShaderName != "csgo_foliage.vfx" && (Flag("F_VERTEX_COLOR") == 1 || Flag("F_PAINT_VERTEX_COLORS") == 1))
            painted.Add(id);
        var normal = Tex("g_tNormal", "g_tLayer1NormalRoughness");
        materials.Add(new {
            color = Tex("g_tColor", "g_tColor1"),
            normal = normal >= 0 ? normal : Tex("g_tNormal1"),
            ao = Tex("g_tAmbientOcclusion", "g_tLayer1AmbientOcclusion"),
            color2 = Tex("g_tLayer2Color"), normal2 = Tex("g_tLayer2NormalRoughness"),
            ao2 = Tex("g_tLayer2AmbientOcclusion"), mask = Tex("g_tBlendModulation"),
            tintMask = Tex("g_tTintMask"), metal = Tex("g_tMetalness"),
            transparent, backfaces = Flag("F_RENDER_BACKFACES") == 1,
            parameters = new float[] {
                a.X, a.Y, a.Z, alpha, b.X, b.Y, b.Z, Scalar("g_flBlendSoftness", .15f),
                scale.X, scale.Y, Flag("F_FANCY_BLENDING"), Scalar("g_flMetalness"),
                Scalar("g_flModelTintAmount", 1), Scalar("g_flNormalMapScaleFactor", 1),
                overlay ? 1 : 0, transparent ? 1 : 0,
            },
        });
        return id;
    }

    void AddMesh(Mesh mesh, KVObject obj, GameFileLoader files)
    {
        var draws = mesh.Data.GetArray("m_sceneObjects")
            .SelectMany(o => o.GetArray("m_drawCalls")).ToArray();
        var layouts = new Dictionary<string, Attributes>();
        var buffers = mesh.VBIB;
        void Draw(KVObject call, Matrix4x4 transform, Vector3 tint)
        {
            var path = call.GetStringProperty("m_material") ?? call.GetStringProperty("m_pMaterial");
            if (path == null || Mesh.IsOccluder(call)) return;
            var material = AddMaterial(files, path);
            if (material < 0) return;
            if (call.ContainsKey("m_vTintColor")) tint *= call.GetSubCollection("m_vTintColor").ToVector3();
            var ids = call.GetArray("m_vertexBuffers").Select(k => k.GetInt32Property("m_hBuffer")).ToArray();
            var key = string.Join(',', ids);
            if (!layouts.TryGetValue(key, out var attrs))
            {
                attrs = new Attributes();
                foreach (var id in ids) attrs.Read(buffers.VertexBuffers[id]);
                layouts.Add(key, attrs);
            }
            var ib = buffers.IndexBuffers[call.GetSubCollection("m_indexBuffer").GetInt32Property("m_hBuffer")];
            var source = GltfModelExporter.ReadIndices(ib, call.GetInt32Property("m_nStartIndex"),
                call.GetInt32Property("m_nIndexCount"), call.GetInt32Property("m_nBaseVertex"));
            if (source.Length == 0) return;
            var min = source.Min();
            var max = source.Max();
            var packed = new Vertex[max - min + 1];
            var lower = new Vector3(float.PositiveInfinity);
            var upper = new Vector3(float.NegativeInfinity);
            var lit = Mesh.HasBakedLightingFromLightMap(call);
            var paintColors = painted.Contains(material) ? attrs.Color : null;
            if (lit && attrs.Light == null) throw new InvalidDataException("Missing lightmap UV for " + path);
            for (int i = min; i <= max; i++)
            {
                var pos = Vector3.Transform(attrs.Positions[i], transform);
                lower = Vector3.Min(lower, pos);
                upper = Vector3.Max(upper, pos);
                var uv = attrs.UV[i];
                var normal = Vector3.Normalize(Vector3.TransformNormal(attrs.Normals[i], transform));
                var tangent = attrs.Tangents[i];
                var axis = Vector3.Normalize(Vector3.TransformNormal(new Vector3(tangent.X, tangent.Y, tangent.Z), transform));
                var light = lit ? attrs.Light![i] * lightmapScale : Vector2.Zero;
                var blend = attrs.Blend?[i].X ?? 0;
                var paint = paintColors?[i] ?? Vector4.One;
                var rgb = tint * new Vector3(paint.X, paint.Y, paint.Z);
                packed[i - min] = new Vertex(pos, uv, Pack(normal, 1, true), Pack(axis, tangent.W, true),
                    Unorm16(light.X) | (Unorm16(light.Y) << 16), Pack(rgb, lit ? 1 : 0, false),
                    Pack(new Vector3(blend, paint.W, 0), 0, false));
            }
            for (int i = 0; i < source.Length; i++) source[i] += vertexCount - min;
            var probe = lit ? 0 : ProbeIndex(obj.GetInt32Property("m_nLightProbeVolumePrecomputedHandshake"), (lower + upper) / 2);
            batches.Add(new Batch(material, indexCount, source.Length, [lower.X, lower.Y, lower.Z, upper.X, upper.Y, upper.Z],
                obj.GetInt32Property("m_nOverlayRenderOrder"), probe));
            Append(vertices, MemoryMarshal.AsBytes(packed.AsSpan()));
            Append(indices, MemoryMarshal.AsBytes(source.AsSpan()));
            indexCount += source.Length;
            vertexCount += packed.Length;
        }

        if (!obj.ContainsKey("m_aggregateMeshes"))
        {
            var transform = obj.GetArray("m_vTransform").ToMatrix4x4();
            var tint = obj.GetSubCollection("m_vTintColor").ToVector4();
            foreach (var call in draws)
                Draw(call, transform, tint.W == 0 ? Vector3.One : new Vector3(tint.X, tint.Y, tint.Z));
            return;
        }
        var fragments = obj.GetArray("m_aggregateMeshes");
        var transforms = obj.GetArray("m_fragmentTransforms");
        var transformIndex = 0;
        var mask = fragments.Aggregate(0u, (m, f) => m | f.GetUInt32Property("m_nLODGroupMask"));
        var highestDetail = mask & (0u - mask);
        foreach (var part in fragments)
        {
            var matrix = part.GetBooleanProperty("m_bHasTransform") == true
                ? transforms[transformIndex++].ToMatrix4x4() : Matrix4x4.Identity;
            var lod = part.GetUInt32Property("m_nLODGroupMask");
            if (lod != 0 && (lod & highestDetail) == 0) continue;
            Draw(draws[part.GetInt32Property("m_nDrawCallIndex")], matrix,
                part.GetSubCollection("m_vTintColor").ToVector3() / 255f);
        }
    }

    static uint Unorm16(float x) => (uint)Math.Clamp(MathF.Round(x * 65535), 0, 65535);

    static uint Pack(Vector3 v, float w, bool signed)
    {
        uint Byte(float x) => signed ? (uint)(int)MathF.Round(Math.Clamp(x, -1, 1) * 127) & 255
            : (uint)MathF.Round(Math.Clamp(x, 0, 1) * 255);
        return Byte(v.X) | (Byte(v.Y) << 8) | (Byte(v.Z) << 16) | (Byte(w) << 24);
    }

    sealed class Attributes
    {
        public Vector3[] Positions = [], Normals = [];
        public Vector4[] Tangents = [];
        public Vector2[] UV = [];
        public Vector2[]? Light;
        public Vector4[]? Blend, Color;

        public void Read(VBIB.OnDiskBufferData buffer)
        {
            foreach (var field in buffer.InputLayoutFields)
            {
                switch (field.SemanticName, field.SemanticIndex)
                {
                    case ("POSITION", 0): Positions = VBIB.GetVector3AttributeArray(buffer, field); break;
                    case ("NORMAL", 0): (Normals, Tangents) = VBIB.GetNormalTangentArray(buffer, field); break;
                    case ("TEXCOORD", 0): UV = VBIB.GetVector2AttributeArray(buffer, field); break;
                    case ("TEXCOORD", 3): Light = VBIB.GetVector2AttributeArray(buffer, field); break;
                    case ("TEXCOORD", 4): Blend = VBIB.GetVector4AttributeArray(buffer, field); break;
                    case ("COLOR", 0): Color = VBIB.GetVector4AttributeArray(buffer, field); break;
                }
            }
        }
    }
}
