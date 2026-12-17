async function local(path, signal) {
  const response = await fetch('/__cs2/' + path, { signal, mode: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw Error('Local CS2 data unavailable.');
  return response;
}

export async function sceneData(id, signal, progress) {
  const manifest = document.querySelector('meta[name="awpy-packs"]')?.content;
  if (manifest) {
    const { loadPack } = await import('./packs.js');
    const pack = await loadPack(manifest, id, signal, (ratio) => progress?.(Math.floor(ratio * 70)));
    return { ...pack, uploadProgress: (pct) => progress?.(70 + Math.floor(pct * 0.3)) };
  }
  const path = id === 'players' ? 'players/' : '';
  const scene = await (await local(path + 'scene', signal)).json();
  const readBlock = async (i) => (await local(path + 'blocks/' + i, signal)).arrayBuffer();
  return { scene, readBlock, uploadProgress: progress };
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

  async function upload(data, vertexStride, signal, readBlock, progress = () => {}) {
    const { materials, textures, sizes } = data;
    if (Math.max(data.vertexCount * vertexStride, data.indexCount * 4) > device.limits.maxBufferSize)
      throw Error('This scene exceeds the GPU limits.');
    const total = sizes.reduce((a, b) => a + b, 0);
    let received = 0;
    const assignments = sizes.map(() => []);
    const views = [];
    let extraLight;
    // Cache's 268-slice HDR texture can exceed both the array layer limit and
    // the driver's single-allocation limit. Split the two probe volumes in Z.
    const splitProbes = data.probeLight != null &&
      textures[data.probeShadow].layers > 256;
    const colors = new Set(materials.flatMap((m) => [m.color, m.color2, m.eyeColor]));
    textures.forEach(({ block, offset, width, height, format, levels, layers }, id) => {
      assignments[block].push((bytes) => {
        // BC mips contain 4x4 blocks, with eight bytes for BC1/BC4 and 16 otherwise.
        const bc = format.startsWith('bc');
        const stride = bc ? (/^bc[14]/.test(format) ? 8 : 16) : 4;
        // Stack the six directions vertically in each Z slice. A 2D array
        // can sample BC data without requiring compressed 3D textures.
        const faces = id === data.probeLight ? 6 : 1;
        const slices = layers / faces;
        const split = splitProbes && (id === data.probeLight || id === data.probeShadow);
        const depth = split ? Math.ceil(slices / 2) : slices;
        // Keep the smaller shadow slices side by side to stay within the
        // WebGPU budget of 16 sampled textures in the world fragment shader.
        const columns = split && id === data.probeShadow ? 2 : 1;
        if (depth > device.limits.maxTextureArrayLayers ||
            Math.max(width * columns, height * faces) > device.limits.maxTextureDimension2D)
          throw Error('This texture exceeds the GPU limits.');
        const image = texture(width * columns, height * faces, format + (colors.has(id) ? '-srgb' : ''), levels.length, depth);
        const extra = split && id === data.probeLight ? texture(width, height * faces, format, 1, depth) : null;
        if (extra) extraLight = extra.createView({ dimension: '2d-array' });
        for (const [mipLevel, length] of levels.entries()) {
          const w = width >> mipLevel, h = height >> mipLevel;
          const bytesPerRow = stride * (bc ? w / 4 : w);
          const rowsPerImage = bc ? h / 4 : h;
          if (length !== bytesPerRow * rowsPerImage * layers || offset + length > bytes.byteLength)
            throw Error('Invalid CS2 texture dimensions.');
          for (let face = 0; face < faces; face++) {
            for (let start = 0; start < slices; start += depth) {
              const count = Math.min(depth, slices - start);
              const target = start && extra ? extra : image;
              const origin = [start && !extra ? w : 0, face * h, 0];
              device.queue.writeTexture({ texture: target, mipLevel, origin }, bytes,
                { offset, bytesPerRow, rowsPerImage }, [w, h, count]);
              offset += bytesPerRow * rowsPerImage * count;
            }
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
        signal.throwIfAborted();
        const bytes = await readBlock(i);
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
    return { vertices, indices, views, poses, extraLight };
  }
  return { uniform, texture, buffer, upload, destroy };
}
