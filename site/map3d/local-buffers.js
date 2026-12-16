export async function local(path, signal) {
  const response = await fetch('/__cs2/' + path, { signal, mode: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw Error('Local CS2 data unavailable.');
  return response;
}

export function localResources(device) {
  const resources = [];
  const keep = (resource) => { resources.push(resource); return resource; };
  const destroy = () => { for (const r of resources) r.destroy(); };
  const buffer = (size, usage) =>
    keep(device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST }));
  function uniform(values) {
    const data = new Float32Array(values);
    const result = buffer(data.byteLength, GPUBufferUsage.UNIFORM);
    device.queue.writeBuffer(result, 0, data);
    return { buffer: result };
  }
  function texture(width, height, format, levels = 1, layers = 1) {
    return keep(device.createTexture({
      size: [width, height, layers], format, mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    }));
  }

  async function upload(data, vertexStride, signal, path = '', progress = () => {}) {
    const { materials, textures, sizes } = data;
    const total = sizes.reduce((a, b) => a + b, 0);
    let received = 0;
    const assignments = sizes.map(() => []);
    const views = [];
    const colors = new Set(materials.flatMap((m) => [m.color, m.color2, m.eyeColor]));
    textures.forEach(({ block, offset, width, height, format, levels, layers }, id) => {
      assignments[block].push((bytes) => {
        // BC mips contain 4x4 blocks, with eight bytes for BC1/BC4 and 16 otherwise.
        const bc = format.startsWith('bc');
        const stride = bc ? (/^bc[14]/.test(format) ? 8 : 16) : 4;
        // Stack the six directions vertically in each Z slice. A 2D array
        // can sample BC data without requiring compressed 3D textures.
        const faces = id === data.probeLight ? 6 : 1;
        const depth = layers / faces;
        const image = texture(width, height * faces, format + (colors.has(id) ? '-srgb' : ''), levels.length, depth);
        for (const [mipLevel, length] of levels.entries()) {
          const w = width >> mipLevel, h = height >> mipLevel;
          const bytesPerRow = stride * (bc ? w / 4 : w);
          const rowsPerImage = bc ? h / 4 : h;
          if (length !== bytesPerRow * rowsPerImage * layers || offset + length > bytes.byteLength)
            throw Error('Invalid CS2 texture dimensions.');
          for (let face = 0; face < faces; face++) {
            device.queue.writeTexture({ texture: image, mipLevel, origin: [0, face * h, 0] }, bytes,
              { offset, bytesPerRow, rowsPerImage }, [w, h, depth]);
            offset += length / faces;
          }
        }
        views[id] = image.createView({ dimension: id === data.sky ? 'cube' : depth > 1 ? '2d-array' : '2d' });
      });
    });
    function geometry(ids, size, usage) {
      const gpu = buffer(size, usage);
      let written = 0;
      for (const id of ids) {
        const start = written;
        assignments[id].push((bytes) => device.queue.writeBuffer(gpu, start, bytes));
        written += sizes[id];
      }
      if (written !== size) throw Error('Invalid local geometry length.');
      return gpu;
    }
    const vertices = geometry(data.vertices, data.vertexCount * vertexStride, GPUBufferUsage.VERTEX);
    const indices = geometry(data.indices, data.indexCount * 4, GPUBufferUsage.INDEX);

    const poses = new Float32Array(data.poseFloats ?? 0);
    let cursor = 0;
    for (const i of data.poses ?? []) {
      const start = cursor;
      assignments[i].push((bytes) => poses.set(new Float32Array(bytes), start));
      cursor += sizes[i] / 4;
    }
    if (cursor !== poses.length) throw Error('Invalid animation data.');

    // Bound in-flight allocations even when the GPU is slower than localhost.
    let next = 0;
    async function load() {
      while (next < sizes.length) {
        const i = next++;
        const bytes = await (await local(path + 'blocks/' + i, signal)).arrayBuffer();
        signal.throwIfAborted();
        if (bytes.byteLength !== sizes[i]) throw Error('Incomplete CS2 scene data.');
        for (const write of assignments[i]) write(bytes);
        received += sizes[i];
        progress(Math.floor(100 * received / total));
        await device.queue.onSubmittedWorkDone();
      }
    }
    await Promise.all([load(), load(), load()]);
    signal.throwIfAborted();
    return { vertices, indices, views, poses };
  }
  return { uniform, texture, buffer, upload, destroy };
}
