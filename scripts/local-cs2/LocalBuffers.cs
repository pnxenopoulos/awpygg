using System.Numerics;
using ValveResourceFormat;
using ValveResourceFormat.IO;
using ValveResourceFormat.ResourceTypes;

// The live preview and pack exporter share a reader with different texture budgets.
abstract class LocalBuffers(int materialLimit)
{
    protected readonly List<MemoryStream> blocks = [];
    protected readonly List<object> textures = [];
    readonly Dictionary<string, int> textureIds = [];
    protected readonly List<object> materials = [];
    protected readonly Dictionary<string, int> materialIds = [];
    int textureBlock = -1;

    public int BlockCount => blocks.Count;
    public ReadOnlyMemory<byte> Block(int i) => blocks[i].GetBuffer().AsMemory(0, (int)blocks[i].Length);

    int Allocate(int size)
    {
        blocks.Add(new MemoryStream(size));
        return blocks.Count - 1;
    }

    protected void Append(List<int> ids, ReadOnlySpan<byte> bytes)
    {
        const int chunk = 8 << 20;
        if (ids.Count == 0 || blocks[ids[^1]].Length + bytes.Length > chunk)
            ids.Add(Allocate(Math.Max(chunk, bytes.Length)));
        blocks[ids[^1]].Write(bytes);
    }

    protected int AddTexture(GameFileLoader loader, string? path, int? maxSize = null, bool volume = false, bool mipmaps = true)
    {
        if (string.IsNullOrEmpty(path)) return -1;
        var limit = maxSize ?? materialLimit;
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
        while (!volume && mip + 1 < tex.NumMipLevels && Math.Max(tex.Width, tex.Height) >> mip > limit) mip++;
        // A few authored maps have no smaller mip. Preserve their final native
        // level and flag the exception for consumers and the verifier.
        var nativeFallback = !volume && (Math.Max(tex.Width, tex.Height) >> mip) > limit;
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
        textures.Add(new { width, height, format, levels, block, offset, layers, nativeFallback });
        return id;
    }

    protected static uint Pack(Vector3 v, float w, bool signed)
    {
        uint Byte(float x) => signed ? (uint)(int)MathF.Round(Math.Clamp(x, -1, 1) * 127) & 255
            : (uint)MathF.Round(Math.Clamp(x, 0, 1) * 255);
        return Byte(v.X) | (Byte(v.Y) << 8) | (Byte(v.Z) << 16) | (Byte(w) << 24);
    }
}
