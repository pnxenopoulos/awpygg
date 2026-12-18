// Dust II format 8.2. Texture data is uploaded in the source block format.
// Only color images get sRGB views. Lightmaps, masks and normals are linear.
export const dustShader = `
struct Scene {
  view: mat4x4f,
  light: mat4x4f,
  sun: vec4f,
  bounds: vec4f,
  camera: vec4f,
}
struct Lighting {
  direction: vec4f, // w selects the sun channel in the direct-shadow atlas
  color: vec4f,     // linear RGB and intensity
  mode: vec4f,
}
struct Material {
  base: vec4f,      // tint and alpha reference
  second: vec4f,    // layer tint and blend softness
  blend: vec4f,     // UV scale, blending mode and metalness
  surface: vec4f,   // tint amount, normal strength, overlay, transparency
}
@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<uniform> sun: Lighting;
@group(0) @binding(2) var tile: sampler;
@group(0) @binding(3) var atlas: sampler;
@group(0) @binding(4) var indirect: texture_2d<f32>;
@group(0) @binding(5) var directional: texture_2d<f32>;
@group(0) @binding(6) var shadows: texture_2d<f32>;
struct Probe {
  low: vec4f,
  high: vec4f,
  size: vec4f,
  offset: vec4f,
  rowX: vec4f,
  rowY: vec4f,
  rowZ: vec4f,
}
@group(0) @binding(7) var probeLight: texture_2d_array<f32>;
@group(0) @binding(8) var probeShadow: texture_2d_array<f32>;
@group(0) @binding(9) var<uniform> probes: array<Probe, 128>;
@group(0) @binding(10) var playerDepth: texture_depth_2d;
@group(0) @binding(11) var playerCompare: sampler_comparison;
@group(0) @binding(12) var extraLight: texture_2d_array<f32>;
@group(0) @binding(15) var sky: texture_cube<f32>;
@group(0) @binding(16) var<uniform> skyExposure: f32;
@group(1) @binding(0) var<uniform> mat: Material;
@group(1) @binding(1) var albedo: texture_2d<f32>;
@group(1) @binding(2) var normalRoughness: texture_2d<f32>;
@group(1) @binding(3) var occlusion: texture_2d<f32>;
@group(1) @binding(4) var albedo2: texture_2d<f32>;
@group(1) @binding(5) var normalRoughness2: texture_2d<f32>;
@group(1) @binding(6) var occlusion2: texture_2d<f32>;
@group(1) @binding(7) var modulation: texture_2d<f32>;
@group(1) @binding(8) var tintMask: texture_2d<f32>;
@group(1) @binding(9) var metalness: texture_2d<f32>;

fn display(linear: vec3f) -> vec3f {
  let x = max(vec3f(0), linear);
  let mapped = x * (2.51 * x + vec3f(.03)) / (x * (2.43 * x + vec3f(.59)) + vec3f(.14));
  return pow(mapped, vec3f(1. / 2.2));
}

struct SkyVertex {
  @builtin(position) clip: vec4f,
  @location(0) ray: vec3f,
}
@vertex fn skyVertex(@builtin(vertex_index) i: u32) -> SkyVertex {
  let p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[i];
  let rows = transpose(scene.view);
  let r = rows[0].xyz;
  let u = rows[1].xyz;
  let ray = rows[3].xyz + p.x * r / dot(r, r) + p.y * u / dot(u, u);
  return SkyVertex(vec4f(p, 1, 1), ray);
}
@fragment fn skyColor(v: SkyVertex) -> @location(0) vec4f {
  let light = textureSampleLevel(sky, atlas, normalize(v.ray), 0.).rgb;
  return vec4f(display(light * skyExposure), 1);
}

struct Vertex {
  @builtin(position) clip: vec4f,
  @location(0) position: vec3f,
  @location(1) uv: vec2f,
  @location(2) normal: vec3f,
  @location(3) tangent: vec4f,
  @location(4) lightUV: vec2f,
  @location(5) tint: vec4f,
  @location(6) weight: f32,
  @location(7) @interpolate(flat) probe: u32,
}
@vertex fn vertex(@location(0) pos: vec3f, @location(1) uv: vec2f,
    @location(2) normal: vec4f, @location(3) tangent: vec4f, @location(4) lm: vec2f,
    @location(5) tint: vec4f, @location(6) weights: vec4f, @builtin(instance_index) probe: u32) -> Vertex {
  var clip = scene.view * vec4f(pos, 1);
  // Decals share their receiving surface, so bias them slightly towards the eye.
  clip.z -= mat.surface.z * .000002 * clip.w;
  return Vertex(clip, pos, uv, normal.xyz, tangent, lm,
    vec4f(pow(tint.rgb, vec3f(2.2)), tint.w), weights.x, probe);
}

// Large volumes use two HDR arrays and a two-column shadow array.
fn probeSlice(uv: vec2f, slice: i32, shadow: bool) -> vec4f {
  let depth = i32(textureNumLayers(probeLight));
  if (shadow) {
    if (slice >= depth) {
      return textureSampleLevel(probeShadow, atlas, uv + vec2f(.5, 0.), slice - depth, 0.);
    }
    return textureSampleLevel(probeShadow, atlas, uv, slice, 0.);
  }
  if (slice >= depth) {
    return textureSampleLevel(extraLight, atlas, uv, slice - depth, 0.);
  }
  return textureSampleLevel(probeLight, atlas, uv, slice, 0.);
}

// The hardware filters within each slice. Interpolate the final axis here.
fn volume(uv: vec2f, z: f32, shadow: bool) -> vec4f {
  let slice = i32(floor(z));
  return mix(probeSlice(uv, slice, shadow), probeSlice(uv, slice + 1, shadow), fract(z));
}

fn probeLighting(p: Probe, pos: vec3f, normal: vec3f) -> vec4f {
  let world = vec4f(pos, 1.);
  let point = vec3f(dot(p.rowX, world), dot(p.rowY, world), dot(p.rowZ, world));
  let unit = (point - p.low.xyz) / (p.high.xyz - p.low.xyz);
  let voxel = p.offset.xyz + clamp(unit * p.size.xyz, vec3f(.5), p.size.xyz - vec3f(.5));
  let uv = voxel.xy / vec2f(textureDimensions(probeShadow));
  let z = voxel.z - .5;
  let shadow = volume(uv, z, true)[u32(sun.direction.w)];
  var ambient = vec3f(0.);
  for (var axis = 0; axis < 3; axis++) {
    let side = f32(axis) + select(0., 3., normal[axis] < 0.);
    let sampleUV = vec2f(voxel.x / f32(textureDimensions(probeLight).x), (uv.y + side) / 6.);
    ambient += volume(sampleUV, z, false).rgb * normal[axis] * normal[axis];
  }
  return vec4f(ambient, 1. - shadow);
}

fn paint(amount: f32, mask: vec4f) -> f32 {
  let mode = mat.blend.z;
  if (mode == 0) { return amount; }
  let midpoint = select(mask.g, mask.a, mode == 3);
  let radius = max(.002, select(mat.second.a, mask.r, mode == 1));
  return smoothstep(max(0., midpoint - radius), min(1., midpoint + radius), amount);
}

// Source 2 stores the tangent-space upper hemisphere in two channels.
fn bump(rg: vec2f, strength: f32) -> vec3f {
  let xy = vec2f(rg.x + rg.y - 256. / 255., rg.y - rg.x);
  return normalize(vec3f(xy * strength, max(.001, 1. - abs(xy.x) - abs(xy.y))));
}

@fragment fn shade(v: Vertex) -> @location(0) vec4f {
  let uv = v.uv;
  let uv2 = uv * mat.blend.xy;
  let weight = paint(v.weight, textureSample(modulation, tile, uv2));
  let base = textureSample(albedo, tile, uv);
  let layer = textureSample(albedo2, tile, uv2);
  let nr = mix(textureSample(normalRoughness, tile, uv),
               textureSample(normalRoughness2, tile, uv2), weight);
  let ao = mix(textureSample(occlusion, tile, uv).r, textureSample(occlusion2, tile, uv2).r, weight);
  let tint = mix(vec3f(1), v.tint.rgb, mat.surface.x * textureSample(tintMask, tile, uv).r);
  let rgb = mix(base.rgb * mat.base.rgb, layer.rgb * mat.second.rgb, weight) * tint;
  let metal = max(mat.blend.w, textureSample(metalness, tile, uv).g);
  if (v.position.z > scene.sun.w || base.a < mat.base.w) { discard; }
  let alpha = select(1., base.a, mat.surface.w > 0.);
  if (alpha < .02) { discard; }

  let N = normalize(v.normal);
  let T = normalize(v.tangent.xyz);
  let B = cross(N, T) * v.tangent.w;
  let local = bump(nr.xy, mat.surface.y);
  let n = normalize(T * local.x + B * local.y + N * local.z);
  let L = sun.direction.xyz;
  var ambient: vec3f;
  var sunlight: f32;
  if (v.tint.a > .5) {
    let lit = textureSampleLevel(indirect, atlas, v.lightUV, 0.).rgb;
    let dir = textureSampleLevel(directional, atlas, v.lightUV, 0.).rgb;
    let xy = dir.xy * 2. - 1.;
    let z = sqrt(max(.04, 1. - dot(xy, xy)));
    let response = max(0., dot(local, vec3f(xy, z))) / z;
    ambient = lit * mix(response, 1., dir.b);
    sunlight = 1. - textureSampleLevel(shadows, atlas, v.lightUV, 0.)[u32(sun.direction.w)];
  } else {
    let light = probeLighting(probes[v.probe], v.position, n);
    ambient = light.rgb;
    sunlight = light.w;
  }
  if (sun.mode.y > 0.) {
    let q = (scene.light * vec4f(v.position, 1)).xyz;
    let uv = q.xy * vec2f(.5, -.5) + .5;
    let lit = textureSampleCompareLevel(playerDepth, playerCompare, uv, q.z - .00004);
    sunlight *= lit;
    ambient *= .85 + .15 * lit;
  }
  let diffuse = max(0., dot(n, L));
  let towardEye = normalize(scene.camera.xyz - v.position);
  let halfVector = normalize(towardEye + L);
  let gloss = pow(max(0., dot(n, halfVector)), mix(100., 6., nr.b));
  let specular = mix(vec3f(.045), rgb, metal) * gloss * (1. - nr.b * .75);
  let direct = sun.color.rgb * sun.color.w * sunlight * diffuse;
  let radiance = (ambient * ao + direct) * rgb + specular * direct;
  let mapped = display(radiance * .7);
  let haze = .3 * smoothstep(650., 4650., distance(v.position, scene.camera.xyz)) * scene.camera.w;
  let color = mix(mapped, vec3f(.78, .84, .88), haze);
  return vec4f(color, alpha);
}
`;
