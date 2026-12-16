import { Animator, motionHistory } from './animation.js';
import { livePlayer } from './players.js';
import { local, localResources } from './local-buffers.js';
import { dustShader } from './dust2-shader.js';

// These entry points share the map's scene, tangent-space normal decoding,
// light probes and tone mapping. Geometry-only maps use the sun depth pass.
const agentShader = dustShader + `
@group(0) @binding(12) var<storage, read> palette: array<mat4x4f>;
@group(0) @binding(13) var depth: texture_depth_2d;
@group(0) @binding(14) var pcf: sampler_comparison;
@group(1) @binding(10) var eyeColor: texture_2d<f32>;
@group(1) @binding(11) var eyeMask: texture_2d<f32>;
@group(1) @binding(12) var<uniform> eyes: array<vec4f, 2>;

override jointCount: u32;

fn skinMatrix(instance: u32, joints: vec4u, weights: vec4f) -> mat4x4f {
  let start = (instance >> 6u) * jointCount;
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
  // Project the iris around each bind-space eye center. Player meshes
  // don't use the static world's second UV pair for a lightmap.
  let center = select(eyes[0], eyes[1], p.y < 0.);
  let eyeUV = vec2f(.5) - (p.yz - center.yz) / max(.01, 2. * center.w);
  return Vertex(scene.view * world, world.xyz, uv, n, vec4f(t, tangent.w),
                eyeUV, vec4f(1), 0, instance & 63u);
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

export async function prepareAgents(device, format, scene, shadow, sampler, signal) {
  const { upload, buffer, uniform, destroy } = localResources(device);
  try {
    const data = await (await local('players/scene', signal)).json();
    if (data.version !== 1) throw Error('Incompatible player data.');
    const { views, vertices, indices, poses } = await upload(data, 36, signal, 'players/');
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
          1: views[m.color], 2: views[m.normal], 3: views[m.ao], 9: views[m.metal],
          10: views[m.eyeColor] ?? views[m.color], 11: views[m.eyeMask] ?? views[m.ao], 12: eyes[i],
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
    const matrices = new Float32Array(64 * stride);
    const palette = buffer(matrices.byteLength, GPUBufferUsage.STORAGE);
    const shadowGroup = device.createBindGroup({
      layout: silhouette.getBindGroupLayout(0),
      entries: entries({ 0: { buffer: scene }, 12: { buffer: palette } }),
    });
    const worlds = new WeakMap();
    function bindWorld(pipeline, map) {
      const key = map ?? simple;
      if (!worlds.has(key)) {
        const g = map?.globals;
        const lighting = g ? { 1: g[1], 3: g[3], 7: g[7], 8: g[8], 9: g[9] } : { 13: shadow, 14: sampler };
        worlds.set(key, device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: entries({ 0: { buffer: scene }, 2: tile, 12: { buffer: palette }, ...lighting }),
        }));
      }
      return worlds.get(key);
    }
    return {
      destroy,
      pose(map, { players, previous, time, timeline, pov, cut }) {
        const { elapsed, history } = motionHistory(timeline);
        const visible = [];
        for (const p of players) {
          const rig = rigs.get(p.side);
          if (!rig || !livePlayer(p) || p.id === pov || p.z > cut) continue;
          const last = previous.find((q) => q.id === p.id);
          const slot = visible.length;
          animator.pose(matrices, slot * stride, rig, p, last, elapsed, time, history);
          // Pack the palette slot and light volume into firstInstance.
          const instance = slot * 64 + (map?.probeAt({ x: p.x, y: p.y, z: p.z + 32 }) ?? 0);
          visible.push({ rig, instance, p });
          if (visible.length === 64) break;
        }
        if (visible.length) device.queue.writeBuffer(palette, 0, matrices, 0, visible.length * stride);
        return visible;
      },
      draw(pass, map, visible, depthOnly = false) {
        const { pipeline, groups } = map ? baked : simple;
        pass.setPipeline(depthOnly ? silhouette : pipeline);
        pass.setBindGroup(0, depthOnly ? shadowGroup : bindWorld(pipeline, map));
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, 'uint32');
        for (const { rig, instance } of visible) {
          for (const draw of rig.draws) {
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
