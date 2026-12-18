using System.Runtime.InteropServices;

// The visibility pipeline in awpy-data welds positions. Rendered vertices must also
// agree on UVs, tangent space, lighting, tint and (for rigs) skinning.
sealed class VertexPool<T> where T : unmanaged
{
    sealed class Bits : IEqualityComparer<T>
    {
        public bool Equals(T a, T b) =>
            MemoryMarshal.AsBytes(new ReadOnlySpan<T>(in a)).SequenceEqual(
                MemoryMarshal.AsBytes(new ReadOnlySpan<T>(in b)));

        public int GetHashCode(T value)
        {
            var hash = new HashCode();
            hash.AddBytes(MemoryMarshal.AsBytes(new ReadOnlySpan<T>(in value)));
            return hash.ToHashCode();
        }
    }

    readonly Dictionary<T, int> known = new(new Bits());

    // Keep the original triangle and draw order. A bounded window avoids keeping
    // millions of high-detail vertices in a second copy of the whole map.
    public int Compact(T[] vertices, int[] indices, int first, int baseVertex)
    {
        if (known.Count >= 131072) known.Clear();
        var remap = new int[vertices.Length];
        foreach (var index in indices) remap[index - first] = 1;
        int count = 0;
        for (int i = 0; i < vertices.Length; i++)
        {
            if (remap[i] == 0) continue;
            var value = vertices[i];
            ref var id = ref CollectionsMarshal.GetValueRefOrAddDefault(known, value, out var present);
            if (!present)
            {
                id = checked(baseVertex + count);
                vertices[count++] = value;
            }
            remap[i] = id;
        }
        for (int i = 0; i < indices.Length; i++) indices[i] = remap[indices[i] - first];
        return count;
    }
}
