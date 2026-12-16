import { local, localResources } from './local-buffers.js';
import { projection } from './scene.js';
import { dustShader } from './dust2-shader.js';

const vertexStride = 40;
const layout = ['float32x3', 'float32x2', 'snorm8x4', 'snorm8x4', 'unorm16x2', 'unorm8x4', 'unorm8x4'];
const attributes = layout.map((format, shaderLocation) => ({
  format, shaderLocation, offset: [0, 12, 20, 24, 28, 32, 36][shaderLocation],
}));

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

export async function prepareDust(device, format, scene, shadow, sampler, signal, progress) {
  const { uniform, texture, upload, destroy } = localResources(device);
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
    const { materials, sun } = data;
    const { vertices, indices, views } = await upload(data, vertexStride, signal, '', progress);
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
        { binding: 15, resource: views[data.sky] },
        { binding: 16, resource: uniform([data.skyExposure]) },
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
      views[data.probeLight], views[data.probeShadow], uniform(probes), shadow, sampler,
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
    let casting = false;
    return {
      triangles: data.indexCount / 3,
      // Moving players share the world's probe textures and sun settings.
      globals,
      playerShadows(models) {
        if (casting !== (models.length > 0)) {
          casting = !casting;
          device.queue.writeBuffer(lighting.buffer, 36, new Float32Array([Number(casting)]));
        }
        if (!casting) return null;
        // Fit the orthographic pass to the players. Static objects already
        // have their own baked shadows in the level's direct-light atlas.
        const target = ['x', 'y', 'z'].map((axis) => {
          const positions = models.map(({ p }) => p[axis]);
          return (Math.max(...positions) + Math.min(...positions)) / 2;
        });
        const radius = Math.max(...models.map(({ p }) =>
          Math.hypot(p.x - target[0], p.y - target[1], p.z - target[2])));
        const span = Math.max(512, 1.5 * (radius + 120));
        const [x, y, z] = sun.direction;
        return projection({ target, yaw: Math.atan2(-y, -x), pitch: Math.asin(z), distance: 2 * span }, 1, span, true);
      },
      probeAt({ x, y, z }) {
        const i = data.probes.findIndex((p) => x >= p[0] && y >= p[1] && z >= p[2] &&
          x <= p[4] && y <= p[5] && z <= p[6]);
        return i < 0 ? data.probes.length - 1 : i;
      },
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
