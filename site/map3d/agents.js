import { Animator, itemName, motionHistory, viewAction } from './animation.js';
import { livePlayer } from './players.js';
import { sceneData, localResources } from './local-buffers.js';
import { dustShader } from './dust2-shader.js';

// These entry points share the map's scene, tangent-space normal decoding,
// light probes and tone mapping. Geometry-only maps use the sun depth pass.
const agentShader = dustShader + `
@group(0) @binding(17) var<storage, read> palette: array<mat4x4f>;
@group(0) @binding(13) var depth: texture_depth_2d;
@group(0) @binding(14) var pcf: sampler_comparison;
@group(1) @binding(10) var eyeColor: texture_2d<f32>;
@group(1) @binding(11) var eyeMask: texture_2d<f32>;
@group(1) @binding(12) var<uniform> eyes: array<vec4f, 2>;

override jointCount: u32;

fn skinMatrix(instance: u32, joints: vec4u, weights: vec4f) -> mat4x4f {
  let start = ((instance >> 7u) & 255u) * jointCount;
  let w = weights / dot(weights, vec4f(1));
  return palette[start + joints.x] * w.x + palette[start + joints.y] * w.y
       + palette[start + joints.z] * w.z + palette[start + joints.w] * w.w;
}
@vertex fn silhouette(@location(0) p: vec3f, @location(4) joints: vec4u, @location(5) weights: vec4f,
    @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return scene.light * (skinMatrix(instance, joints, weights) * vec4f(p, 1));
}
@vertex fn skin(@location(0) p: vec3f, @location(1) uv: vec2f,
    @location(2) normal: vec4f, @location(3) tangent: vec4f,
    @location(4) joints: vec4u, @location(5) weights: vec4f,
    @builtin(instance_index) instance: u32) -> Vertex {
  let skinning = skinMatrix(instance, joints, weights);
  let world = skinning * vec4f(p, 1);
  let n = (skinning * vec4f(normal.xyz, 0)).xyz;
  let t = (skinning * vec4f(tangent.xyz, 0)).xyz;
  if ((instance & 32768u) != 0u) {
    let axes = transpose(scene.view);
    let aspect = length(axes[1].xyz) / length(axes[0].xyz);
    let basis = mat3x3f(axes[3].xyz, -normalize(axes[0].xyz), normalize(axes[1].xyz));
    let q = world.xyz;
    // Reserve a narrow depth interval for the arms, independent of walls.
    let clip = vec4f(-q.y * 1.97 / aspect, q.z * 1.97, .001 * (q.x - .25), q.x);
    return Vertex(clip, scene.camera.xyz + basis * q, uv, basis * n, vec4f(basis * t, tangent.w),
                  vec2f(0), vec4f(1), 0, instance & 127u);
  }
  // Project the iris around each bind-space eye center. Player meshes
  // don't use the static world's second UV pair for a lightmap.
  let center = select(eyes[0], eyes[1], p.y < 0.);
  let eyeUV = vec2f(.5) - (p.yz - center.yz) / max(.01, 2. * center.w);
  return Vertex(scene.view * world, world.xyz, uv, n, vec4f(t, tangent.w),
                eyeUV, vec4f(1), 0, instance & 127u);
}

struct Surface {
  color: vec3f,
  normal: vec3f,
  ao: f32,
  roughness: f32,
  metal: f32,
}
fn cloth(v: Vertex) -> Surface {
  let tex = textureSample(normalRoughness, tile, v.uv);
  var base = textureSample(albedo, tile, v.uv).rgb;
  if (eyes[0].w > 0.) {
    let iris = textureSample(eyeColor, tile, v.lightUV);
    base = mix(base, iris.rgb, textureSample(eyeMask, tile, v.uv).r);
  }
  let ao = textureSample(occlusion, tile, v.uv).r;
  let metal = textureSample(metalness, tile, v.uv).g;
  let n = normalize(v.normal);
  let t = normalize(v.tangent.xyz);
  let b = cross(n, t) * v.tangent.w;
  let local = bump(tex.xy, 1.);
  return Surface(base, normalize(t * local.x + b * local.y + n * local.z), ao, tex.b, metal);
}

fn illuminate(v: Vertex, m: Surface, ambient: vec3f, direction: vec3f, sunlight: vec3f) -> vec4f {
  if (v.position.z > scene.sun.w) { discard; }
  let eye = normalize(scene.camera.xyz - v.position);
  let shine = max(0., dot(m.normal, normalize(eye + direction)));
  let spec = mix(vec3f(.04), m.color, m.metal) * pow(shine, mix(100., 6., m.roughness));
  let direct = sunlight * max(0., dot(m.normal, direction));
  let lit = (ambient * m.ao + direct) * m.color + spec * direct;
  return vec4f(display(.7 * lit), 1);
}

@fragment fn baked(v: Vertex) -> @location(0) vec4f {
  let m = cloth(v);
  let probe = probeLighting(probes[v.probe], v.position, m.normal);
  return illuminate(v, m, probe.rgb, sun.direction.xyz, sun.color.rgb * sun.color.w * probe.w);
}
@fragment fn simple(v: Vertex) -> @location(0) vec4f {
  let m = cloth(v);
  let q = (scene.light * vec4f(v.position, 1)).xyz;
  let uv = q.xy * vec2f(.5, -.5) + .5;
  let visibility = textureSampleCompareLevel(depth, pcf, uv, q.z - .0003);
  return illuminate(v, m, vec3f(.55, .61, .7), scene.sun.xyz, visibility * vec3f(2., 1.65, 1.35));
}
`;

const attributes = ['float32x3', 'float32x2', 'snorm8x4', 'snorm8x4', 'uint8x4', 'unorm8x4']
  .map((format, shaderLocation) => ({
    format, shaderLocation, offset: [0, 12, 20, 24, 28, 32][shaderLocation],
  }));

export async function prepareAgents(device, format, scene, shadow, sampler, signal, progress, pack) {
  const { upload, buffer, uniform, texture, destroy } = localResources(device);
  try {
    const { scene: data, readBlock } = pack ?? await sceneData('players', signal);
    if (data.version !== 2) throw Error('Incompatible player data.');
    const { views, vertices, indices, poses } = await upload(data, 36, signal, readBlock, progress);
    function solid(r, g, b) {
      const image = texture(1, 1, 'rgba8unorm');
      device.queue.writeTexture({ texture: image }, new Uint8Array([r, g, b, 255]), {}, [1, 1]);
      return image.createView();
    }
    const white = solid(255, 255, 255), flat = solid(128, 128, 200), black = solid(0, 0, 0);
    const animator = new Animator(data, poses);
    const module = device.createShaderModule({ code: agentShader });
    const eyes = data.materials.map((m) => uniform(m.eyes));
    const entries = (resources) => Object.entries(resources).map(([key, resource]) =>
      ({ binding: Number(key), resource }));
    const vertex = {
      module, entryPoint: 'skin', constants: { jointCount: animator.joints },
      buffers: [{ arrayStride: 36, attributes }],
    };
    const depthStencil = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
    async function surface(entryPoint) {
      const pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex,
        fragment: { module, entryPoint, targets: [{ format }] },
        depthStencil,
        primitive: { cullMode: 'back' },
        multisample: { count: 4 },
      });
      const groups = data.materials.map((m, i) => device.createBindGroup({
        layout: pipeline.getBindGroupLayout(1),
        entries: entries({
          1: views[m.color] ?? white, 2: views[m.normal] ?? flat, 3: views[m.ao] ?? white, 9: views[m.metal] ?? black,
          10: views[m.eyeColor] ?? white, 11: views[m.eyeMask] ?? black, 12: eyes[i],
        }),
      }));
      return { pipeline, groups };
    }
    const [simple, baked, silhouette] = await Promise.all([
      surface('simple'), surface('baked'), device.createRenderPipelineAsync({
        layout: 'auto', vertex: { ...vertex, entryPoint: 'silhouette' }, depthStencil,
      }),
    ]);
    signal.throwIfAborted();
    const rigs = new Map(data.models.map((m) => [m.side, m]));
    const tile = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
    const stride = animator.joints * 16;
    const capacity = 160;
    const matrices = new Float32Array(capacity * stride);
    const palette = buffer(matrices.byteLength, GPUBufferUsage.STORAGE);
    const shadowGroup = device.createBindGroup({
      layout: silhouette.getBindGroupLayout(0),
      entries: entries({ 0: { buffer: scene }, 17: { buffer: palette } }),
    });
    const worlds = new WeakMap();
    function bindWorld(pipeline, map) {
      const key = map ?? simple;
      if (!worlds.has(key)) {
        const g = map?.globals;
        const lighting = g ? { 1: g[1], 3: g[3], 7: g[7], 8: g[8], 9: g[9], 12: g[12] } : { 13: shadow, 14: sampler };
        worlds.set(key, device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: entries({ 0: { buffer: scene }, 2: tile, 17: { buffer: palette }, ...lighting }),
        }));
      }
      return worlds.get(key);
    }
    return {
      destroy,
      pose(map, { players, previous, time, timeline, pov, scoped, cut }) {
        const { elapsed, history } = motionHistory(timeline);
        const effects = timeline?.effects;
        const visible = [], view = [], flares = [];
        let slots = 0;
        // Low seven bits select a light probe. Bit 15 selects the POV projection.
        function add(draws, p, firstPerson = false) {
          const probe = map?.probeAt({ x: p.x, y: p.y, z: p.z + 32 }) ?? 0;
          const instance = (firstPerson ? 32768 : 0) + slots++ * 128 + probe;
          (firstPerson ? view : visible).push({ draws, instance, p });
        }
        for (const p of players) {
          const rig = rigs.get(p.side);
          if (!rig || !livePlayer(p) || p.z > cut || slots + 2 > capacity) continue;
          const last = previous.find((q) => q.id === p.id);
          const item = p.flags & 8 ? null : data.equipment[itemName(p)];
          if (p.id === pov) {
            if (scoped || !item) continue;
            const action = viewAction(item, p, time, timeline);
            const moving = last && Math.hypot(last.x - p.x, last.y - p.y) > 4 * elapsed;
            const at = animator.view(matrices, slots * stride, rig, item, action, time, moving);
            if (action.shot < .065) flares.push({ at, age: action.shot, view: true });
            add(rig.arms, p, true);
            add(item.draws, p, true);
            continue;
          }
          const shot = item?.fire ? effects?.shotAges.get(p.id) : undefined;
          animator.pose(matrices, slots * stride, rig, p, last, elapsed, time, history, effects);
          add(rig.draws, p);
          if (item) {
            const at = animator.held(matrices, slots * stride, rig, item);
            if (shot < .065) flares.push({ at, age: shot });
            add(item.draws, p);
          }
        }
        function prop(key, [x, y, z], yaw) {
          const item = data.equipment[key];
          if (!item || z > cut || slots >= capacity) return;
          const c = Math.cos(yaw), s = Math.sin(yaw);
          const transform = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, z, 1];
          for (let i = 0; i < item.parents.length; i++) matrices.set(transform, slots * stride + i * 16);
          add(item.draws, { x, y, z });
        }
        if (effects?.bomb) prop('c4', effects.bomb.position, 0);
        else if (effects?.dropped) prop('c4', effects.dropped, 0);
        for (const flight of effects?.flights ?? []) {
          const key = { smoke: 'smokegrenade', he: 'hegrenade' }[flight.kind] ?? flight.kind;
          prop(key, flight.head.slice(1), time * 9);
        }
        if (slots) device.queue.writeBuffer(palette, 0, matrices, 0, slots * stride);
        return { visible, view, flares };
      },
      draw(pass, map, visible, depthOnly = false) {
        const { pipeline, groups } = map ? baked : simple;
        pass.setPipeline(depthOnly ? silhouette : pipeline);
        pass.setBindGroup(0, depthOnly ? shadowGroup : bindWorld(pipeline, map));
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, 'uint32');
        for (const { draws, instance } of visible) {
          for (const draw of draws) {
            if (!depthOnly) pass.setBindGroup(1, groups[draw.material]);
            pass.drawIndexed(draw.count, 1, draw.first, 0, instance);
          }
        }
      },
    };
  } catch (error) {
    destroy();
    throw error;
  }
}
