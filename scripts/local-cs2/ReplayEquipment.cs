using System.Numerics;
using System.Runtime.InteropServices;
using SteamDatabase.ValvePak;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.IO;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.ResourceTypes.ModelAnimation;
using ValveResourceFormat.ResourceTypes.ModelAnimation2;

sealed partial class ReplayModels
{
    const string ViewSkeleton = "animation/skeletons/characters/viewmodel.vnmskel";
    readonly Dictionary<string, int> viewTracks = new(StringComparer.OrdinalIgnoreCase);

    static Bone[] ReadBones(GameFileLoader files, string path)
    {
        using var resource = files.LoadFileCompiled(path);
        return Skeleton.FromSkeletonData(((BinaryKV3)resource!.DataBlock!).Data).Bones;
    }

    // Resolve only stock equipment from the package directory. No demo or
    // request parameter is used as a filename.
    Dictionary<string, object> ReadEquipment(Package package, GameFileLoader files)
    {
        var viewBones = ReadBones(files, ViewSkeleton);
        foreach (var b in viewBones) viewTracks.Add(b.Name, b.Index);
        var folders = package.Entries!["vnmclip_c"].Select(e => e.GetFullPath()[..^2])
            .Where(p => p.StartsWith("animation/anims/viewmodel/"))
            .ToLookup(p => p.Split('/')[^2]);
        var result = new Dictionary<string, object>();
        foreach (var entry in package.Entries["vmdl_c"])
        {
            var path = entry.GetFullPath()[..^2];
            if (!path.StartsWith("weapons/models/")) continue;
            var folder = path.Split('/')[^2];
            var file = Path.GetFileNameWithoutExtension(path);
            if (!file.StartsWith("weapon_") || (!file.EndsWith("_" + folder) && file != "weapon_incendiarygrenade"))
                continue;
            var group = folder switch {
                "ak47" => "rifle_ak",
                "m4a1_silencer" => "rifle_m4a4",
                "usp_silencer" => "_default_pistol",
                "knife_default_ct" => "_default_knife",
                "c4" => folder,
                _ when folder.StartsWith("knife_") => folder,
                "decoy" => "_default_grenade",
                _ when path.Contains("/grenade/") => "grenade_" + folder,
                _ when file.StartsWith("weapon_pist_") => "pistol_" + folder,
                _ => "rifle_" + folder,
            };
            var paths = folders[group].OrderBy(p => p.Length);
            string? Find(params string[] actions) => paths.FirstOrDefault(p =>
                actions.Any(action => Path.GetFileName(p).StartsWith(action)));
            var idle = Find("idle_", "idle1_");
            if (idle == null) continue;
            using var resource = files.LoadFileCompiled(path);
            if (resource?.DataBlock is not Model model) continue;
            var bones = model.Skeleton.Bones;
            var inverse = Inverses(bones);
            var parts = model.GetEmbeddedMeshes().Select(m => m.Name).ToArray();
            var body = new[] { "body_hd", "body", "body_legacy" }.First(parts.Contains);
            var draws = ReadMesh(files, model, inverse, [body, "c4_screen"], true);
            object? Clip(string? name) => name == null ? null : ReadView(files, name, viewBones, bones);
            result.Add(folder, new {
                draws, idle = Clip(idle), fire = Clip(Find("shoot1_", "shoot_right1_")),
                draw = Clip(Find("draw_")), reload = Clip(Find("reload_")),
                plant = Clip(Find("plant_")), toss = Clip(Find("throw_overhand_")),
                parents = bones.Select(b => b.Parent?.Index ?? -1).ToArray(),
                inverse = MemoryMarshal.Cast<Matrix4x4, float>(inverse.AsSpan()).ToArray(),
            });
        }
        return result;
    }

    // View clips can have two synchronized skeletons. Compose each in its
    // own space, then attach the secondary skeleton to the view socket.
    object ReadView(GameFileLoader files, string path, Bone[] viewBones, Bone[] itemBones)
    {
        using var resource = files.LoadFileCompiled(path);
        if (resource?.DataBlock is not AnimationClip clip || clip.IsAdditive ||
            clip.SkeletonName != ViewSkeleton || clip.NumFrames < 1)
            throw new InvalidDataException("Unexpected view clip " + path);
        var secondary = clip.SecondaryAnimations.FirstOrDefault();
        Bone[] extra = secondary == null ? [] : ReadBones(files, secondary.SkeletonName);
        var slot = viewTracks["wpn"];
        var track = itemBones.Select(b => Array.FindIndex(extra, a =>
            a.Name.Equals(b.Name, StringComparison.OrdinalIgnoreCase))).ToArray();
        for (int i = 0; i < track.Length; i++)
            if (track[i] >= 0) track[i] += viewBones.Length;
        if (track[0] < 0) track[0] = slot;
        int count = viewBones.Length + extra.Length;
        var frame = new FrameBone[count];
        var data = new float[clip.NumFrames * count * 8];
        int cursor = 0;
        void Compose(Bone[] bones, int offset)
        {
            foreach (var b in bones)
            {
                int i = offset + b.Index;
                var local = frame[i];
                int parent = b.Parent != null ? offset + b.Parent.Index : (offset == 0 ? -1 : slot);
                if (parent >= 0)
                {
                    var p = frame[parent];
                    local = new FrameBone(p.Position + Vector3.Transform(local.Position * p.Scale, p.Angle),
                        p.Scale * local.Scale, Quaternion.Normalize(p.Angle * local.Angle));
                    frame[i] = local;
                }
                WriteBone(data, ref cursor, local);
            }
        }
        var hands = new FrameBone[viewBones.Length];
        var item = new FrameBone[extra.Length];
        for (int n = 0; n < clip.NumFrames; n++)
        {
            clip.ReadFrame(n, hands);
            hands.CopyTo(frame, 0);
            Compose(viewBones, 0);
            if (secondary == null) continue;
            secondary.ReadFrame(Math.Min(n, secondary.NumFrames - 1), item);
            item.CopyTo(frame, hands.Length);
            Compose(extra, hands.Length);
        }
        var start = poseFloats;
        Append(poses, MemoryMarshal.AsBytes(data.AsSpan()));
        poseFloats += data.Length;
        return new { start, frames = clip.NumFrames, duration = clip.Duration, count, track, tip = viewTracks["wpnTip"] };
    }
}
