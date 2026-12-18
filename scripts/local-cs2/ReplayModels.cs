using System.Numerics;
using System.Runtime.InteropServices;
using SteamDatabase.ValvePak;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.IO;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.ResourceTypes.ModelAnimation;
using ValveResourceFormat.ResourceTypes.ModelAnimation2;
using ValveResourceFormat.Serialization.KeyValues;
using Material = ValveResourceFormat.ResourceTypes.Material;

// Keep the controller's position in demo coordinates and use in-place, third-person clips.
sealed partial class ReplayModels : LocalBuffers
{
    const string SkeletonPath = "animation/skeletons/characters/worldmodel.vnmskel";
    readonly List<int> vertices = [], indices = [], poses = [];
    readonly Dictionary<string, object> clips = [];
    readonly Dictionary<string, int> tracks;
    readonly VertexPool<Vertex> pool = new();
    int vertexCount, indexCount, poseFloats;

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    readonly record struct Vertex(Vector3 Position, Vector2 UV, uint Normal, uint Tangent, uint Joints, uint Weights);

    public object Manifest { get; }

    public ReplayModels(string directory, int materialLimit = 512) : base(materialLimit)
    {
        using var package = new Package();
        package.Read(Path.Combine(directory, "pak01_dir.vpk"));
        using var files = new GameFileLoader(package, null);
        using var skeleton = files.LoadFileCompiled(SkeletonPath);
        var bones = Skeleton.FromSkeletonData(((BinaryKV3)skeleton!.DataBlock!).Data).Bones;
        tracks = bones.ToDictionary(b => b.Name, b => b.Index, StringComparer.OrdinalIgnoreCase);
        var equipment = ReadEquipment(package, files);
        var models = new[] { ReadModel(files, "tm_phoenix", 2), ReadModel(files, "ctm_sas", 3) };
        using var breathing = files.LoadFileCompiled("animation/anims/world/shared/breathing.vnmclip");
        var overlay = (AnimationClip)breathing!.DataBlock!;
        if (!overlay.IsAdditive || overlay.SkeletonName != SkeletonPath ||
            overlay.TrackCompressionSettings.Length != tracks.Count)
            throw new InvalidDataException("Unexpected breathing animation.");
        foreach (var stance in new[] { "rifle", "pistol", "knife" })
        {
            void Read(string action, AnimationClip? layer = null) => ReadClip(files, stance + "/" + action,
                $"{stance}/_default_{stance}/{action}_{stance}", layer);
            Read("idle", overlay);
            Read("idle_crouch", overlay);
            ReadClip(files, stance + "/defuse", $"shared/defuse/defuse_loop_{stance}");
            ReadClip(files, stance + "/defuse_crouch", $"shared/defuse/defuse_crouch_loop_{stance}");
            Read("inair_stand");
            Read("inair_crouch_stand");
            foreach (var gait in new[] { "walk", "run", "crouch" })
            foreach (var direction in new[] { "n", "ne", "e", "se", "s", "sw", "w", "nw" })
                Read(gait + "_" + direction);
        }
        ReadClip(files, "rifle/fire", "rifle/_default_rifle/shoot_rifle", additive: true);
        ReadClip(files, "pistol/fire", "pistol/pistol_glock/shoot_glock", additive: true);
        foreach (var suffix in new[] { "", "_crouch" })
        {
            ReadClip(files, "c4/plant" + suffix, "equipment/c4/planting" + suffix);
            ReadClip(files, "c4/hold" + suffix, $"equipment/c4/idle{suffix}_c4.vnmclip+non_additive");
            ReadClip(files, "grenade/hold" + suffix, $"grenade/_default_grenade/idle{suffix}_grenade.vnmclip+non_additive");
        }
        Manifest = new {
            version = 2, models, equipment, vertices, indices, vertexCount, indexCount, materials, textures,
            poses, poseFloats, trackCount = tracks.Count, clips, sizes = blocks.Select(b => b.Length).ToArray(),
        };
        Console.WriteLine($"Local players ready: {models.Length} rigs, {equipment.Count} items, {clips.Count} world clips, " +
            $"{indexCount / 3:N0} triangles, {blocks.Sum(b => b.Length) / 1048576} MiB in memory.");
    }

    static void WriteBone(float[] data, ref int i, FrameBone bone)
    {
        data[i++] = bone.Position.X;
        data[i++] = bone.Position.Y;
        data[i++] = bone.Position.Z;
        data[i++] = bone.Scale;
        data[i++] = bone.Angle.X;
        data[i++] = bone.Angle.Y;
        data[i++] = bone.Angle.Z;
        data[i++] = bone.Angle.W;
    }

    // Frame data is shared across teams. The world skeleton and the two
    // skinned meshes have different joint orderings and accessory bones.
    void ReadClip(GameFileLoader files, string key, string path, AnimationClip? layer = null, bool additive = false)
    {
        using var resource = files.LoadFileCompiled("animation/anims/world/" + path + ".vnmclip");
        if (resource?.DataBlock is not AnimationClip clip || clip.SkeletonName != SkeletonPath ||
            clip.IsAdditive != additive || clip.TrackCompressionSettings.Length != tracks.Count ||
            clip.NumFrames < 1 || clip.Duration <= 0)
            throw new InvalidDataException("Unsupported world animation: " + key);
        var frames = layer?.NumFrames ?? clip.NumFrames;
        var duration = layer?.Duration ?? clip.Duration;
        var frame = new FrameBone[tracks.Count];
        var delta = new FrameBone[tracks.Count];
        var data = new float[frames * tracks.Count * 8];
        var i = 0;
        for (int n = 0; n < frames; n++)
        {
            // The base idle is a held pose. Apply the longer breathing
            // loop in parent space before composing the bone hierarchy.
            clip.ReadFrame(layer == null ? n : 0, frame);
            layer?.ReadFrame(n, delta);
            for (int j = 0; j < frame.Length; j++)
            {
                var bone = frame[j];
                if (layer != null)
                    bone = new FrameBone(bone.Position + delta[j].Position, bone.Scale + delta[j].Scale,
                        bone.Angle * delta[j].Angle);
                WriteBone(data, ref i, bone);
            }
        }
        clips.Add(key, new { start = poseFloats, frames, duration });
        Append(poses, MemoryMarshal.AsBytes(data.AsSpan()));
        poseFloats += data.Length;
    }

    object ReadModel(GameFileLoader files, string name, int side)
    {
        using var resource = files.LoadFileCompiled($"agents/models/{name}/{name}.vmdl");
        if (resource?.DataBlock is not Model model) throw new InvalidDataException(name);
        var bones = model.Skeleton.Bones;
        var inverse = Inverses(bones);
        var draws = ReadMesh(files, model, inverse, ["thirdperson_body", "thirdperson_default_gloves"]);
        var arms = ReadMesh(files, model, inverse, ["firstperson_default_gloves_arms", "firstperson_sleeves"]);
        // Hold poses replace the torso and prop tracks while the lower
        // body continues following the locomotion clip.
        var upper = new bool[bones.Length];
        foreach (var b in bones)
            upper[b.Index] = b.Name is "spine_0" or "wpnPivot" ||
                b.Parent is { } parent && upper[parent.Index];
        return new {
            name, side, draws, arms, upper,
            socket = Array.FindIndex(bones, b => b.Name == "wpn"),
            viewTrack = bones.Select(b => viewTracks.GetValueOrDefault(b.Name, -1)).ToArray(),
            parents = bones.Select(b => b.Parent?.Index ?? -1).ToArray(),
            track = bones.Select(b => tracks.GetValueOrDefault(b.Name, -1)).ToArray(),
            spine = Array.FindIndex(bones, b => b.Name == "spine_2"),
            rest = bones.SelectMany(b => new[] { b.Position.X, b.Position.Y, b.Position.Z, 1,
                b.Angle.X, b.Angle.Y, b.Angle.Z, b.Angle.W }).ToArray(),
            inverse = MemoryMarshal.Cast<Matrix4x4, float>(inverse.AsSpan()).ToArray(),
        };
    }

    static Matrix4x4[] Inverses(Bone[] bones)
    {
        var inverse = new Matrix4x4[bones.Length];
        foreach (var b in bones)
        {
            var parent = b.Parent?.Index ?? -1;
            if (parent >= b.Index) throw new InvalidDataException("Expected parent-first skeleton.");
            inverse[b.Index] = parent < 0 ? b.InverseBindPose : inverse[parent] * b.InverseBindPose;
        }
        return inverse;
    }

    List<object> ReadMesh(GameFileLoader files, Model model, Matrix4x4[] inverse, string[] parts, bool item = false)
    {
        var bones = model.Skeleton.Bones;
        var draws = new List<object>();
        foreach (var (mesh, meshIndex, part) in model.GetEmbeddedMeshes())
        {
            if (!parts.Contains(part)) continue;
            var remap = model.GetRemapTable(meshIndex);
            // The view rig combines shoulder and upper arm into a control
            // that folds back into the camera. Extend the forearm skinning
            // through the short sleeve ends on first-person meshes only.
            if (part.StartsWith("firstperson_") && remap != null)
            {
                remap = remap.ToArray();
                for (int i = 0; i < remap.Length; i++)
                {
                    var name = bones[remap[i]].Name;
                    if (!name.StartsWith("arm_upper_")) continue;
                    var forearm = "arm_lower_" + name["arm_upper_".Length];
                    remap[i] = Array.FindIndex(bones, b => b.Name == forearm);
                }
            }
            var buffers = mesh.VBIB;
            foreach (var call in mesh.Data.GetArray("m_sceneObjects").SelectMany(o => o.GetArray("m_drawCalls")))
            {
                var path = call.GetStringProperty("m_material") ?? call.GetStringProperty("m_pMaterial");
                if (path == null || Mesh.IsOccluder(call) || path.Contains("sticker_gaps")) continue;
                var vb = buffers.VertexBuffers[call.GetArray("m_vertexBuffers")[0].GetInt32Property("m_hBuffer")];
                var ib = buffers.IndexBuffers[call.GetSubCollection("m_indexBuffer").GetInt32Property("m_hBuffer")];
                var source = GltfModelExporter.ReadIndices(ib, call.GetInt32Property("m_nStartIndex"),
                    call.GetInt32Property("m_nIndexCount"), call.GetInt32Property("m_nBaseVertex"));
                var first = source.Min();
                var packed = new Vertex[source.Max() - first + 1];
                VBIB.RenderInputLayoutField Field(string semantic) =>
                    vb.InputLayoutFields.First(f => f.SemanticName == semantic && f.SemanticIndex == 0);
                var positions = VBIB.GetVector3AttributeArray(vb, Field("POSITION"));
                var uv = VBIB.GetVector2AttributeArray(vb, Field("TEXCOORD"));
                var (normals, tangents) = VBIB.GetNormalTangentArray(vb, Field("NORMAL"));
                var joints = VBIB.GetBlendIndicesArray(vb, Field("BLENDINDICES"), remap);
                var weights = vb.InputLayoutFields.Any(f => f.SemanticName == "BLENDWEIGHT")
                    ? VBIB.GetBlendWeightsArray(vb, Field("BLENDWEIGHT")) : null;
                for (int i = first; i < first + packed.Length; i++)
                {
                    var t = tangents[i];
                    var w = weights?[i] ?? Vector4.UnitX;
                    uint ids = 0;
                    for (int k = 0; k < 4; k++)
                    {
                        var joint = joints[i * 4 + k];
                        if (joint >= bones.Length) throw new InvalidDataException("Invalid joint in " + part);
                        ids |= (uint)joint << (k * 8);
                    }
                    packed[i - first] = new Vertex(positions[i], uv[i], Pack(normals[i], 1, true),
                        Pack(new(t.X, t.Y, t.Z), t.W, true), ids, Pack(new(w.X, w.Y, w.Z), w.W, false));
                }
                var added = pool.Compact(packed, source, first, vertexCount);
                draws.Add(new { material = ReadMaterial(files, path, bones, inverse, item), first = indexCount, count = source.Length });
                Append(vertices, MemoryMarshal.AsBytes(packed.AsSpan(0, added)));
                Append(indices, MemoryMarshal.AsBytes(source.AsSpan()));
                indexCount += source.Length;
                vertexCount += added;
            }
        }
        if (draws.Count == 0) throw new InvalidDataException("Missing mesh " + parts[0]);
        return draws;
    }

    int ReadMaterial(GameFileLoader files, string path, Bone[] bones, Matrix4x4[] inverse, bool item)
    {
        if (materialIds.TryGetValue(path, out var id)) return id;
        using var resource = files.LoadFileCompiled(path);
        if (resource?.DataBlock is not Material mat) throw new InvalidDataException(path);
        int Texture(string key) => AddTexture(files, mat.TextureParams.GetValueOrDefault(key), item ? 512 : null);
        var eyes = new float[8];
        var hasEyes = mat.IntParams.GetValueOrDefault("F_EYEBALLS") == 1;
        if (hasEyes)
        {
            foreach (var b in bones.Where(b => b.Name is "eyeball_l" or "eyeball_r"))
            {
                Matrix4x4.Invert(inverse[b.Index], out var bind);
                var p = bind.Translation;
                int start = p.Y > 0 ? 0 : 4;
                eyes[start] = p.X;
                eyes[start + 1] = p.Y;
                eyes[start + 2] = p.Z;
                eyes[start + 3] = mat.FloatParams["g_flEyeBallRadius1"];
            }
        }
        id = materials.Count;
        materialIds.Add(path, id);
        materials.Add(new {
            color = Texture("g_tColor"), normal = Texture("g_tNormal"),
            ao = Texture("g_tAmbientOcclusion"), metal = Texture("g_tMetalness"),
            eyes, eyeColor = hasEyes ? Texture("g_tEyeAlbedo1") : -1,
            eyeMask = hasEyes ? Texture("g_tEyeMask1") : -1,
        });
        return id;
    }
}
