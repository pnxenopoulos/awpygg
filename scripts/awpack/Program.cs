using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

// A pack starts with AWGG and a little-endian u32 format version. Each
// frame is a little-endian u32 byte count followed by one gzip member.
const int PackVersion = 1;
if (args.Length != 3)
{
    Console.Error.WriteLine("Usage: Pack <game/csgo> <map ID or players> <output directory>");
    return 2;
}

var (game, id, output) = (args[0], args[1], args[2]);
var players = id == "players";
if (!players && !File.ReadLines(Path.Combine(AppContext.BaseDirectory, "maps.txt")).Contains(id))
    throw new ArgumentException("Unknown map " + id);
if (!BitConverter.IsLittleEndian) throw new PlatformNotSupportedException("Little endian required");
var version = int.Parse(File.ReadLines(Path.Combine(game, "steam.inf"))
    .Single(line => line.StartsWith("ClientVersion=", StringComparison.Ordinal)).Split('=')[1]);

LocalBuffers input = players ? new ReplayModels(game) : new MapScene(game, id);
var scene = JsonSerializer.SerializeToElement(input is MapScene map ? map.Manifest : ((ReplayModels)input).Manifest,
    JsonSerializerOptions.Web);
var codecs = Enumerable.Repeat("raw", input.BlockCount).ToArray();
foreach (var property in new[] { "vertices", "indices", "poses" })
    if (scene.TryGetProperty(property, out var list))
        foreach (var item in list.EnumerateArray())
            codecs[item.GetInt32()] = property switch {
                "indices" => "delta32", "poses" => "planes32", _ => players ? "planes36" : "planes40"
            };
var hashes = Enumerable.Range(0, input.BlockCount)
    .Select(i => Convert.ToHexStringLower(SHA256.HashData(input.Block(i).Span))).ToArray();

Directory.CreateDirectory(output);
var file = Path.Combine(output, $"{id}.v{PackVersion}.awpack");
var temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
try
{
    using (var writer = new BinaryWriter(File.Open(temporary, FileMode.CreateNew)))
    {
        writer.Write("AWGG"u8);
        // Choose encodings independently. Some BC textures compress better with
        // endpoints separated from selectors, others (like shadows) do not.
        var frames = new byte[input.BlockCount][];
        Parallel.For(0, input.BlockCount, new ParallelOptions { MaxDegreeOfParallelism = 4 }, i =>
        {
            var data = input.Block(i).Span;
            var codec = codecs[i];
            var bytes = codec == "raw" ? Gzip(data) : Gzip(Encode(data, codec));
            if (codec == "raw" && data.Length >= 4096)
            {
                foreach (var width in new[] { 8, 16 })
                {
                    if (data.Length % width != 0) continue;
                    var candidate = Gzip(Split(data, width));
                    if (candidate.Length + 256 >= bytes.Length) continue;
                    codecs[i] = $"split{width}";
                    bytes = candidate;
                }
            }
            else if (codec is "planes36" or "planes40")
            {
                var candidate = Gzip(Encode(data, codec, predict: true));
                if (candidate.Length + 256 < bytes.Length)
                {
                    codecs[i] = "predict" + codec[6..];
                    bytes = candidate;
                }
            }
            frames[i] = bytes;
        });
        writer.Write(PackVersion);
        Frame(writer, Gzip(JsonSerializer.SerializeToUtf8Bytes(new { id, clientVersion = version, scene, codecs, hashes })));
        foreach (var bytes in frames) Frame(writer, bytes);
    }
    File.Move(temporary, file, overwrite: true);
}
finally { File.Delete(temporary); }
Console.WriteLine($"{file}: {new FileInfo(file).Length / 1048576.0:F2} MiB");
return 0;

static void Frame(BinaryWriter writer, byte[] bytes)
{
    writer.Write(bytes.Length);
    writer.Write(bytes);
}

static byte[] Gzip(ReadOnlySpan<byte> data)
{
    using var stream = new MemoryStream();
    using (var gzip = new GZipStream(stream, CompressionLevel.SmallestSize, leaveOpen: true))
        gzip.Write(data);
    return stream.ToArray();
}

static byte[] Split(ReadOnlySpan<byte> data, int width)
{
    int half = width / 2;
    var result = new byte[data.Length];
    for (int i = 0; i < data.Length; i += width)
    {
        data.Slice(i, half).CopyTo(result.AsSpan(i / 2));
        data.Slice(i + half, half).CopyTo(result.AsSpan((data.Length + i) / 2));
    }
    return result;
}

static byte[] Encode(ReadOnlySpan<byte> data, string codec, bool predict = false)
{
    var stride = codec == "delta32" ? 4 : int.Parse(codec.AsSpan("planes".Length));
    if (data.Length % stride != 0) throw new InvalidDataException("Unaligned buffer");
    var result = new byte[data.Length];
    int records = data.Length / stride;
    // Delta-code indices or the bit patterns of the three positions and two
    // UVs. No floating-point operations or rounding occur during conversion.
    int predicted = codec == "delta32" ? 4 : predict ? 20 : 0;
    var words = MemoryMarshal.Cast<byte, int>(data);
    for (int field = 0; field < predicted; field += 4)
    {
        int previous = 0;
        for (int row = 0; row < records; row++)
        {
            int value = words[(row * stride + field) / 4];
            int delta = unchecked(value - previous);
            int zigzag = (delta << 1) ^ (delta >> 31);
            for (int j = 0; j < 4; j++) result[(field + j) * records + row] = (byte)(zigzag >> (8 * j));
            previous = value;
        }
    }
    int dest = predicted * records;
    for (int lane = predicted; lane < stride; lane++)
        for (int i = lane; i < data.Length; i += stride) result[dest++] = data[i];
    return result;
}
