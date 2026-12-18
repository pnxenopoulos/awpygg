import { prepareParticles } from './particles.js';

// Static geometry stays indexed on the GPU. The sun depth map is reusable
// until the cut changes or animated players cast new shadows.
const shader = `
struct Scene {
  view: mat4x4f,
  light: mat4x4f,
  sun: vec4f,
  bounds: vec4f,
  camera: vec4f,
}
@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var shadow: texture_depth_2d;
@group(0) @binding(2) var pcf: sampler_comparison;

struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) kind: f32,
}
@vertex fn fromSun(@location(0) p: vec3f) -> Vertex {
  return Vertex(scene.light * vec4f(p, 1), p, 1);
}
@fragment fn cut(v: Vertex) {
  if (v.world.z > scene.sun.w) { discard; }
}
@vertex fn fromEye(@location(0) p: vec4f) -> Vertex {
  return Vertex(scene.view * vec4f(p.xyz, 1), p.xyz, p.w);
}
@fragment fn shade(v: Vertex) -> @location(0) vec4f {
  let p = v.world;
  let n = normalize(cross(dpdy(p), dpdx(p)));
  let diffuse = max(0.0, dot(n, scene.sun.xyz));
  if (v.kind == 1 && p.z > scene.sun.w) { discard; }
  let light = (scene.light * vec4f(p, 1)).xyz;
  let uv = light.xy * vec2f(.5, -.5) + .5;
  let depth = light.z - .00008 - .00016 / max(.12, diffuse);
  let lit = textureSampleCompareLevel(shadow, pcf, uv, depth);
  if (v.kind != 1) {
    let team = select(vec3f(1, .57, .13), vec3f(.2, .63, 1), v.kind >= 3);
    let tint = (.68 + .46 * diffuse * lit + .17 * n.z) * (1 - fract(v.kind));
    return vec4f(team * tint, 1);
  }
  let q = (p - scene.bounds.xyz) / scene.bounds.w;
  let sky = vec3f(.31, .375, .46) + vec3f(.15, .15, .14) * n.z + vec3f(.055 * n.x - .035 * n.y);
  let sun = vec3f(.65, .46, .25) * lit * diffuse;
  let stone = (sky + sun) * (.86 + .19 * smoothstep(-.07, .09, q.z));
  let haze = smoothstep(.41, .69, max(abs(q.x), abs(q.y)));
  let fog = .32 * smoothstep(450, 3600, distance(p, scene.camera.xyz)) * scene.camera.w;
  let color = mix(stone, vec3f(.74, .82, .89), fog);
  return vec4f(mix(color, vec3f(.075, .095, .13), haze), 1);
}
`;

export async function webgpu(canvas, adapter, lost) {
  const packs = !!document.querySelector('meta[name="awpy-packs"]');
  const configured = packs || !!document.querySelector('meta[name="awpy-local-cs2"]');
  const bc = configured && adapter.features.has('texture-compression-bc');
  // Several maps exceed the default 256 MiB vertex buffer limit.
  const requiredLimits = bc && packs ? {
    maxBufferSize: Math.min(adapter.limits.maxBufferSize, 384 * 2 ** 20),
  } : {};
  const device = await adapter.requestDevice({ requiredFeatures: bc ? ['texture-compression-bc'] : [], requiredLimits });
  device.lost.then(lost);
  const ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'premultiplied' });
  const module = device.createShaderModule({ code: shader });
  const depthFormat = 'depth24plus';
  const pipeline = (sun, players = false) => device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module, entryPoint: sun ? 'fromSun' : 'fromEye',
      buffers: [{
        arrayStride: players ? 16 : 12,
        attributes: [{ shaderLocation: 0, offset: 0, format: players ? 'float32x4' : 'float32x3' }],
      }],
    },
    fragment: { module, entryPoint: sun ? 'cut' : 'shade', targets: sun ? [] : [{ format }] },
    depthStencil: { format: depthFormat, depthCompare: 'less', depthWriteEnabled: true },
    multisample: { count: sun ? 1 : 4 },
  });
  const [sun, world, people] = await Promise.all([pipeline(true), pipeline(false), pipeline(false, true)]);
  const shadow = device.createTexture({
    size: [2048, 2048], format: depthFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  }).createView();
  const sampler = device.createSampler({ compare: 'less-equal', minFilter: 'linear', magFilter: 'linear' });
  const buffer = (size, usage) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  const uniforms = buffer(176, GPUBufferUsage.UNIFORM);
  const drawParticles = await prepareParticles(device, format, uniforms);
  function bindings(pipeline) {
    const resources = [{ buffer: uniforms }];
    if (pipeline !== sun) resources.push(shadow, sampler);
    return device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ resource, binding })),
    });
  }
  const sunGroup = bindings(sun), worldGroup = bindings(world), peopleGroup = bindings(people);
  let color, depth, vertices, indices, players, count, previousCut, detailed, agents;
  let inFlight = 0;
  function target(format) {
    return device.createTexture({
      size: [canvas.width, canvas.height], format, sampleCount: 4,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }
  const depthAttachment = (view) => ({
    view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store',
  });
  return {
    supportsCS2: bc,
    get playersReady() { return !!agents; },
    get busy() { return inFlight >= 2; },
    async loadPlayers(signal, progress, pack) {
      const { prepareAgents } = await import('./agents.js');
      signal.throwIfAborted();
      const models = await prepareAgents(device, format, uniforms, shadow, sampler, signal, progress, pack);
      if (signal.aborted) {
        models.destroy();
        signal.throwIfAborted();
      }
      agents = models;
    },
    unloadPlayers() {
      agents?.destroy();
      agents = null;
    },
    async loadCS2(signal, progress, pack) {
      const { prepareDust } = await import('./dust2.js');
      signal.throwIfAborted();
      const model = await prepareDust(device, format, uniforms, shadow, sampler, signal, progress, pack);
      if (signal.aborted) {
        model.destroy();
        signal.throwIfAborted();
      }
      detailed = model;
    },
    unloadCS2() {
      detailed?.destroy();
      detailed = null;
    },
    upload(mesh) {
      vertices?.destroy();
      indices?.destroy();
      vertices = buffer(mesh.vertices.byteLength, GPUBufferUsage.VERTEX);
      indices = buffer(mesh.indices.byteLength, GPUBufferUsage.INDEX);
      device.queue.writeBuffer(vertices, 0, mesh.vertices);
      device.queue.writeBuffer(indices, 0, mesh.indices);
      count = mesh.indices.length;
      previousCut = undefined;
    },
    draw(scene, actors, replay, effects, time) {
      if (color?.width !== canvas.width || color.height !== canvas.height) {
        color?.destroy();
        depth?.destroy();
        color = target(format);
        depth = target(depthFormat);
      }
      const posed = replay && agents ? agents.pose(detailed, replay) : null;
      const models = posed?.visible ?? [];
      const animated = models.length > 0;
      const lightView = detailed?.playerShadows(models);
      device.queue.writeBuffer(uniforms, 0, scene);
      if (lightView) device.queue.writeBuffer(uniforms, 64, lightView);
      const encoder = device.createCommandEncoder();
      function map(pass, pipeline, group) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, 'uint32');
        pass.drawIndexed(count);
      }
      if (animated || ((!detailed || actors.length) && previousCut !== scene[35])) {
        const pass = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: depthAttachment(shadow) });
        if (!lightView) map(pass, sun, sunGroup);
        if (animated) agents.draw(pass, detailed, models, true);
        pass.end();
        previousCut = animated ? undefined : scene[35];
      }
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: color.createView(), resolveTarget: ctx.getCurrentTexture().createView(),
          loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'discard',
        }],
        depthStencilAttachment: depthAttachment(depth.createView()),
      });
      if (detailed) detailed.draw(pass, scene);
      else map(pass, world, worldGroup);
      if (animated) agents.draw(pass, detailed, models);
      else if (actors.length) {
        if (!players || players.size < actors.byteLength) {
          players?.destroy();
          players = buffer(actors.byteLength, GPUBufferUsage.VERTEX);
        }
        device.queue.writeBuffer(players, 0, actors);
        pass.setPipeline(people);
        pass.setBindGroup(0, peopleGroup);
        pass.setVertexBuffer(0, players);
        pass.draw(actors.length / 4);
      }
      if (effects) drawParticles(pass, scene, effects, posed?.flares, time);
      if (posed?.view.length) agents.draw(pass, detailed, posed.view);
      pass.end();
      device.queue.submit([encoder.finish()]);
      // Keep replay seeking responsive when a detailed frame is expensive.
      if (detailed || animated) {
        inFlight++;
        device.queue.onSubmittedWorkDone().then(() => inFlight--, () => inFlight--);
      }
    },
  };
}
