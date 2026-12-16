import { cameraScale, fieldOfView } from '../fov.js';

// AWMH v1 is the same indexed, Z-up visibility mesh used by Awpy in WASM.
export function decodeMesh(buffer) {
  const invalid = () => { throw Error('Invalid or unsupported Awpy map geometry.'); };
  if (buffer.byteLength < 16) invalid();
  const header = new DataView(buffer);
  const n = header.getUint32(8, true);
  const triangles = header.getUint32(12, true);
  if (header.getUint32(0) !== 0x41574d48 || header.getUint32(4, true) !== 1 ||
      !n || !triangles || buffer.byteLength !== 16 + (n + triangles) * 12) invalid();
  const vertices = new Float32Array(buffer, 16, n * 3);
  const indices = new Uint32Array(buffer, 16 + n * 12);
  for (const index of indices) if (index >= n) invalid();
  for (const coordinate of vertices) if (!Number.isFinite(coordinate)) invalid();
  return { vertices, indices };
}

// Prefer the playable radar area over distant scenery. Fall back to sampled
// bounds on maps without an overview. Vertical origins vary by thousands of units.
export function mapBounds(vertices, radar) {
  const axes = [[], [], []];
  const step = 3 * Math.max(1, Math.floor(vertices.length / 12000));
  let top = -Infinity;
  for (let i = 2; i < vertices.length; i += 3) top = Math.max(top, vertices[i]);
  for (let i = 0; i < vertices.length; i += step)
    for (let a = 0; a < 3; a++) axes[a].push(vertices[i + a]);
  const [x, y, z] = axes.map((values) => {
    values.sort((a, b) => a - b);
    return (q) => values[Math.floor((values.length - 1) * q)];
  });
  const span = radar && !radar.positionOnly
    ? radar.scale * 1024
    : Math.max(x(.99) - x(.01), y(.99) - y(.01), 128);
  const center = radar && !radar.positionOnly
    ? [radar.pos_x + span / 2, radar.pos_y - span / 2, z(.5)]
    : [(x(.01) + x(.99)) / 2, (y(.01) + y(.99)) / 2, z(.5)];
  return { center, span, low: Math.floor(z(.01)), high: Math.ceil(top) };
}

export const radians = Math.PI / 180;
export const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
export const offset = (p, v, k) => p.map((x, i) => x + v[i] * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Source yaw runs from +X toward +Y. Positive pitch looks down.
export function basis(yaw, pitch) {
  const x = Math.cos(yaw), y = Math.sin(yaw);
  const s = Math.sin(pitch), c = Math.cos(pitch);
  return {
    right: [y, -x, 0],
    up: [x * s, y * s, c],
    forward: [x * c, y * c, -s],
  };
}

// The free camera starts above the map.
const flightScale = 1.32;
export function overview({ center, span }, aspect) {
  const yaw = 68 * radians, pitch = 55 * radians;
  // Fit the near corner of the rotated overview as well as the far edge.
  const half = span * (Math.sin(yaw) + Math.cos(yaw)) / 2;
  const distance = half * (Math.cos(pitch) + flightScale * Math.max(Math.sin(pitch), 1 / aspect));
  return {
    target: offset(center, basis(yaw, pitch).forward, -distance),
    // Leave room below the nearer buildings for the bottom controls.
    yaw, pitch: pitch + 6 * radians, distance: 0,
  };
}

export function playerView(p, effects) {
  return {
    fov: fieldOfView(p, effects),
    target: [p.x, p.y, p.z + (p.crouched ? 46 : 64)],
    yaw: p.yaw * radians,
    pitch: p.pitch * radians,
    distance: 0,
  };
}

// Column-major world-to-clip matrix. Both the camera and the orthographic
// sun use [0,1] depth. WebGL remaps it at the end of its vertex stage.
export function projection(camera, aspect, span, sun = false) {
  const { right, up, forward } = basis(camera.yaw, camera.pitch);
  const eye = offset(camera.target, forward, -camera.distance);
  const near = sun ? 0 : Math.max(1, camera.distance / 160);
  const far = sun ? span * 4 : Math.max(span * 5, camera.distance + span * 2);
  const scale = sun ? 1.4 / span : camera.fov ? cameraScale(camera.fov, aspect) : flightScale;
  const depth = (sun ? 1 : far) / (far - near);
  const m = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    const axis = (v) => i < 3 ? v[i] : -dot(v, eye);
    m[i * 4] = axis(right) * scale / aspect;
    m[i * 4 + 1] = axis(up) * scale;
    m[i * 4 + 2] = (axis(forward) - (i === 3 ? near : 0)) * depth;
    m[i * 4 + 3] = sun ? Number(i === 3) : axis(forward);
  }
  return m;
}

export function project(m, { x, y, z }) {
  const component = (i) => x * m[i] + y * m[4 + i] + z * m[8 + i] + m[12 + i];
  const w = component(3);
  if (w <= 0 || component(2) < 0 || component(2) > w) return null;
  const u = component(0) / w, v = component(1) / w;
  return Math.max(Math.abs(u), Math.abs(v)) > 1 ? null : [(1 + u) / 2, (1 - v) / 2];
}

// One ray per pick or chase camera. Test both sides of each triangle, skipping the
// same cutaway as the renderer. u and v are normalized canvas coordinates.
export function pickSurface({ vertices: v, indices }, camera, u, y, aspect, cut) {
  const { right, up, forward } = basis(camera.yaw, camera.pitch);
  const origin = offset(camera.target, forward, -camera.distance);
  const scale = camera.fov ? cameraScale(camera.fov, aspect) : flightScale;
  const ray = offset(offset(forward, right, (2 * u - 1) * aspect / scale), up, (1 - 2 * y) / scale);
  const [dx, dy, dz] = ray;
  let nearest = Infinity;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ex = v[b] - v[a], ey = v[b + 1] - v[a + 1], ez = v[b + 2] - v[a + 2];
    const fx = v[c] - v[a], fy = v[c + 1] - v[a + 1], fz = v[c + 2] - v[a + 2];
    const px = dy * fz - dz * fy, py = dz * fx - dx * fz, pz = dx * fy - dy * fx;
    const det = ex * px + ey * py + ez * pz;
    if (Math.abs(det) < 1e-7) continue;
    const tx = origin[0] - v[a], ty = origin[1] - v[a + 1], tz = origin[2] - v[a + 2];
    const s = (tx * px + ty * py + tz * pz) / det;
    if (s < 0 || s > 1) continue;
    const qx = ty * ez - tz * ey, qy = tz * ex - tx * ez, qz = tx * ey - ty * ex;
    const t = (dx * qx + dy * qy + dz * qz) / det;
    if (t < 0 || s + t > 1) continue;
    const distance = (fx * qx + fy * qy + fz * qz) / det;
    if (distance > 0 && distance < nearest && origin[2] + dz * distance <= cut)
      nearest = distance;
  }
  return nearest < Infinity ? offset(origin, ray, nearest) : null;
}

// Back up from the torso along the reverse view ray. If the player's
// back is against a wall, stay in POV instead of clipping into their head.
export function chaseView(mesh, p) {
  const yaw = p.yaw * radians, pitch = 13 * radians;
  const target = [p.x, p.y, p.z + (p.crouched ? 32 : 43)];
  const reverse = { target, yaw: yaw + Math.PI, pitch: -pitch, distance: 0 };
  const wall = pickSurface(mesh, reverse, .5, .5, 1, Infinity);
  const room = wall ? Math.hypot(...wall.map((n, i) => n - target[i])) - 6 : Infinity;
  if (room < 34) return null;
  const eye = offset(target, basis(yaw, pitch).forward, -Math.min(86, room));
  return { target: eye, yaw, pitch, distance: 0 };
}

export function sceneUniforms(bounds) {
  const { center, span } = bounds;
  const sun = { target: center, yaw: 34 * radians, pitch: 48 * radians, distance: span * 2 };
  const data = new Float32Array(44);
  data.set(projection(sun, 1, span, true), 16);
  data.set(basis(sun.yaw, sun.pitch).forward.map((v) => -v), 32);
  data.set([...center, span], 36);
  return data;
}
