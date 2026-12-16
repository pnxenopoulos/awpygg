// Camera-facing particles for replay events. The shader reads the same
// view-projection matrix and depth attachment as the world.
const shader = `
struct Scene { view: mat4x4f, light: mat4x4f, sun: vec4f, bounds: vec4f, camera: vec4f }
@group(0) @binding(0) var<uniform> scene: Scene;
struct Particle {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) params: vec4f,
}
@vertex fn billboard(@builtin(vertex_index) i: u32, @location(0) center: vec4f,
                     @location(1) params: vec4f) -> Particle {
  let uv = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(-1,1),
                           vec2f(-1,1), vec2f(1,-1), vec2f(1,1))[i];
  let rows = transpose(scene.view);
  let size = uv * center.w;
  var pos = scene.view * vec4f(center.xyz, 1);
  pos.x += size.x * length(rows[0].xyz);
  pos.y += size.y * length(rows[1].xyz);
  if (params.x == 6.) {
    let p = center.xyz;
    let aspect = length(rows[1].xyz) / length(rows[0].xyz);
    pos = vec4f((size.x - p.y) * 1.97 / aspect, (p.z + size.y) * 1.97, .00096 * p.x, p.x);
  }
  if (params.x == 7.) { pos = vec4f(uv, .002, 1.); }
  if (params.x == 8.) { pos = scene.view * vec4f(center.xy + size, center.z, 1.); }
  return Particle(pos, uv, params);
}
fn hash(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2f(1,0)), u.x),
             mix(hash(i + vec2f(0,1)), hash(i + vec2f(1)), u.x), u.y);
}
@fragment fn shade(v: Particle) -> @location(0) vec4f {
  let kind = i32(v.params.x);
  let t = v.params.y;
  let p = v.uv;
  let r = length(p);
  let seed = v.params.w;
  var alpha = v.params.z;
  var color = vec3f(1., .76, .33);
  if (kind == 0 || kind == 7) {
    let q = p * 2.8 + vec2f(seed + t * .12, seed - t * .19);
    let n = noise(q) * .54 + noise(q * 2.3 - t * .12) * .29 + noise(q * 5.5) * .17;
    let light = .36 + .29 * n + .085 * p.y;
    color = vec3f(light, light * .985, light * .96);
    if (kind == 0) { alpha *= 1. - smoothstep(.52, .94, r + .45 * (.5 - n)); }
  } else if (kind == 1) {
    let h = .5 + .5 * p.y;
    let q = vec2f(p.x * 4. + seed, h * 2.7 - t * 4.);
    let n = .63 * noise(q) + .37 * noise(q * 2.7);
    let d = abs(p.x + h * (noise(q * .55) - .5) * .8);
    let hot = n + .55 - .8 * h - d;
    color = mix(vec3f(1., .23, .015), vec3f(1., .96, .58), smoothstep(.4, .99, hot));
    alpha *= smoothstep(.04, .54, hot) * (1. - smoothstep(.55, 1., h)) * smoothstep(.07, .28, h);
  } else if (kind == 8) {
    color = mix(vec3f(1., .2, .02), vec3f(1., .7, .15), exp(-4. * r * r));
    alpha *= (1. - smoothstep(.18, 1., r)) * (.6 + .4 * noise(p * 5. + t));
  } else if (kind == 4) {
    color = vec3f(1., .08, .025);
    alpha *= exp(-6. * r * r);
  } else {
    if (kind == 2) { color = vec3f(1., .96, .83); }
    if (kind == 3) { color = mix(vec3f(.42,.28,.19), vec3f(1.,.76,.35), 1. - t); }
    let glow = exp(-6. * r * r);
    color = mix(color, vec3f(1., .98, .88), glow);
    let rays = pow(abs(cos(5. * atan2(p.y, p.x) + seed)), 8.) * max(0., 1. - r);
    alpha *= min(1., glow * 1.5 + rays * .55);
  }
  return vec4f(color * alpha, alpha);
}
`;

// Each row holds center, radius, type, demo time, opacity and a stable seed.
// Draw translucent layers back to front. No particle survives between seeks.
export function particles(scene, effects, flares = [], time = 0) {
  const rows = [];
  const [ex, ey, ez] = scene.subarray(40, 43);
  const add = (p, size, kind, t, opacity, seed = 0) => {
    if (opacity <= 0 || size <= 0 || (kind !== 6 && p[2] > scene[35])) return;
    const distance = kind === 6 || kind === 7 ? 0 : Math.hypot(p[0] - ex, p[1] - ey, p[2] - ez);
    rows.push({ distance, data: [...p, size, kind, t, opacity, seed] });
  };
  for (const area of effects.areas) {
    const { center, age, remaining } = area;
    if (center[2] > scene[35]) continue;
    if (area.kind === 'smoke') {
      const [x, y, z] = center;
      const scale = Math.min(1, .12 + age * 1.6);
      const density = Math.min(1, remaining / 2);
      const height = z + 65 * scale;
      const inside = Math.hypot(x - ex, y - ey, (height - ez) * 1.32) / (145 * scale);
      if (inside < 1) add(center, 1, 7, age, Math.min(1, (1 - inside) * 5) * density);
      if (inside < .76) continue;
      add([x, y, height], 144 * scale, 0, age, density);
      for (let i = 0; i < 10; i++) {
        const a = i * 2.4;
        const r = (70 + 11 * Math.sin(a * 3 + age * .38)) * scale;
        add([x + r * Math.cos(a), y + r * Math.sin(a), height + 24 * Math.sin(4 * a + age * .25)],
          (95 + 7 * Math.cos(a + age)) * scale, 0, age, .95 * density, i * 7);
      }
    } else {
      const density = Math.min(1, .3 + age * 5, remaining * 4);
      for (const [x, y, z] of area.cells ?? [center]) {
        const seed = (x + 7 * y) % 100;
        const radius = 24 + 6 * Math.cos(seed + age * 7);
        add([x, y, z + 2], 37, 8, age, density * .78, seed);
        add([x, y, z + radius * .78], radius, 1, age, density, seed);
      }
    }
  }
  for (const { at, kind, progress } of effects.bursts) {
    if (kind === 'flashbang') add(at, 65, 2, progress, 1 - progress);
    if (kind === 'he' || kind === 'bomb')
      add(at, (kind === 'he' ? 130 : 520) * (.35 + progress), 3, progress, 1 - progress);
  }
  if (effects.bomb) {
    const [x, y, z] = effects.bomb.position;
    add([x, y, z + 4], 8, 4, time, .55 + .38 * Math.cos(time * 8));
  }
  for (const { at, age, view } of flares)
    add(at, 4.4, view ? 6 : 5, age, .9 * (1 - age / .065), age * 23);
  return rows.sort((a, b) => b.distance - a.distance);
}

export async function prepareParticles(device, format, uniforms) {
  const module = device.createShaderModule({ code: shader });
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'billboard', buffers: [{
      arrayStride: 32, stepMode: 'instance', attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x4' },
        { shaderLocation: 1, offset: 16, format: 'float32x4' },
      ],
    }] },
    fragment: { module, entryPoint: 'shade', targets: [{ format, blend: { color: over, alpha: over } }] },
    depthStencil: { format: 'depth24plus', depthCompare: 'less', depthWriteEnabled: false },
    multisample: { count: 4 },
  });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  });
  let buffer;
  return (pass, scene, effects, flares, time) => {
    const rows = particles(scene, effects, flares, time);
    if (!rows.length) return;
    const data = new Float32Array(rows.flatMap((r) => r.data));
    if (!buffer || buffer.size < data.byteLength) {
      buffer?.destroy();
      buffer = device.createBuffer({ size: Math.max(8192, data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    device.queue.writeBuffer(buffer, 0, data);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, buffer);
    pass.draw(6, rows.length);
  };
}
