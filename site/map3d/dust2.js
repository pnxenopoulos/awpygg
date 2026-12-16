import { dustShader } from './dust2-shader.js';

const vertexStride = 40;
const layout = ['float32x3', 'float32x2', 'snorm8x4', 'snorm8x4', 'unorm16x2', 'unorm8x4', 'unorm8x4'];
const attributes = layout.map((format, shaderLocation) => ({
  format, shaderLocation, offset: [0, 12, 20, 24, 28, 32, 36][shaderLocation],
}));

async function local(path, signal) {
  const response = await fetch('/__cs2/' + path, { signal, mode: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw Error('Local CS2 data unavailable.');
  return response;
}

// Plane tests keep off-screen props out of the draw list during first-person playback.
function planes(view) {
  const row = (r) => [0, 4, 8, 12].map((i) => view[i + r]);
  const w = row(3);
  return [row(2), row(2).map((n, i) => w[i] - n),
    ...[row(0), row(1)].flatMap((v) => [
      v.map((n, i) => w[i] - n), v.map((n, i) => w[i] + n),
    ])];
}

function visible(frustum, box) {
  return frustum.every(([x, y, z, d]) =>
    x * box[x < 0 ? 0 : 3] + y * box[y < 0 ? 1 : 4] + z * box[z < 0 ? 2 : 5] + d >= 0);
}

export async function prepareDust(device, format, scene, signal, progress) {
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
  function solid(...pixel) {
    const image = texture(1, 1, 'rgba8unorm');
    device.queue.writeTexture({ texture: image }, new Uint8Array(pixel), {}, [1, 1]);
    return image.createView();
  }

  try {
    const data = await (await local('scene', signal)).json();
    if (data.version !== 1) throw Error('Incompatible local CS2 reader.');
    const module = device.createShaderModule({ code: dustShader });
    const sky = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'skyVertex' },
      fragment: { module, entryPoint: 'skyColor', targets: [{ format }] },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: 4 },
    });
    // Some cloth meshes have coincident triangles with separate lightmap
    // charts on each side. Respect the material's backface flag.
    const surface = (cullMode) => device.createRenderPipelineAsync({
      layout: 'auto',
      primitive: { cullMode },
      vertex: {
        module, entryPoint: 'vertex',
        buffers: [{ arrayStride: vertexStride, attributes }],
      },
      fragment: {
        module, entryPoint: 'shade',
        targets: [{ format, blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        } }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
      multisample: { count: 4 },
    });
    const [single, double] = await Promise.all([surface('back'), surface('none')]);
    const { materials, textures, sun, sizes } = data;
    const total = sizes.reduce((a, b) => a + b, 0);
    let received = 0;
    const assignments = sizes.map(() => []);
    const views = [];
    const colors = new Set(materials.flatMap((m) => [m.color, m.color2]));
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
      if (written !== size) throw Error('Invalid Dust II geometry length.');
      return gpu;
    }
    const vertices = geometry(data.vertices, data.vertexCount * vertexStride, GPUBufferUsage.VERTEX);
    const indices = geometry(data.indices, data.indexCount * 4, GPUBufferUsage.INDEX);

    // Bound in-flight allocations even when the GPU is slower than localhost.
    let next = 0;
    async function load() {
      while (next < sizes.length) {
        const i = next++;
        const bytes = await (await local('blocks/' + i, signal)).arrayBuffer();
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
    const bind = (pipeline, group, entries) => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(group),
      entries: entries.map((resource, binding) => ({ binding, resource })),
    });
    const lighting = uniform([...sun.direction, sun.channel,
      ...sun.color.map((value) => Math.pow(value, 2.2)), sun.brightness, 0, 0, 0, 0]);
    const atlas = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const skyGroup = device.createBindGroup({
      layout: sky.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: scene } },
        { binding: 3, resource: atlas },
        { binding: 10, resource: views[data.sky] },
        { binding: 11, resource: uniform([data.skyExposure]) },
      ],
    });
    const probes = new Float32Array(64 * 16);
    probes.set(data.probes.flat());
    const globals = [
      { buffer: scene }, lighting,
      device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear',
        minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4 }),
      atlas,
      ...data.lightmaps.map((id) => views[id]),
      views[data.probeLight], views[data.probeShadow], uniform(probes),
    ];
    const worlds = new Map([single, double].map((p) => [p, bind(p, 0, globals)]));
    const white = solid(255, 255, 255, 255), black = solid(0, 0, 0, 255), flat = solid(128, 128, 255, 255);
    const pipelines = materials.map((m) => m.backfaces ? double : single);
    const groups = materials.map((m, i) => bind(pipelines[i], 1, [
      uniform(m.parameters), views[m.color] ?? white, views[m.normal] ?? flat, views[m.ao] ?? white,
      views[m.color2] ?? white, views[m.normal2] ?? flat, views[m.ao2] ?? white,
      views[m.mask] ?? white, views[m.tintMask] ?? white, views[m.metal] ?? black,
    ]));
    const ordered = data.draws.sort((a, b) =>
      Number(materials[a.material].transparent) - Number(materials[b.material].transparent));
    return {
      triangles: data.indexCount / 3,
      destroy,
      setMode(mode) {
        const value = { cs2: 0, albedo: 1, lighting: 2 }[mode];
        device.queue.writeBuffer(lighting.buffer, 32, new Float32Array([value]));
      },
      draw(pass, view) {
        if (view[43]) {
          pass.setPipeline(sky);
          pass.setBindGroup(0, skyGroup);
          pass.draw(3);
        }
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, 'uint32');
        const frustum = planes(view);
        let previous = -1;
        for (const { material, count, first, bounds, probe } of ordered) {
          if (bounds[2] > view[35] || !visible(frustum, bounds)) continue;
          if (pipelines[previous] !== pipelines[material]) {
            pass.setPipeline(pipelines[material]);
            pass.setBindGroup(0, worlds.get(pipelines[material]));
          }
          if (previous !== material) pass.setBindGroup(1, groups[material]);
          previous = material;
          pass.drawIndexed(count, 1, first, 0, probe);
        }
      },
    };
  } catch (error) {
    destroy();
    throw error;
  }
}
