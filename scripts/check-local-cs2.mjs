// Optional integration check. Requires a running make serve-cs2.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Animator } from '../site/map3d/animation.js';

const port = Number(process.argv[2] ?? 4184);
const get = (path, headers) => fetch('http://127.0.0.1:' + port + path, { headers });
for (const path of ['/', '/tools/map-viewer/']) {
  const marker = /<meta name="awpy-local-cs2" content="de_dust2"/;
  assert.match(await (await get(path)).text(), marker);
  assert.doesNotMatch(await readFile(new URL('../dist' + path + 'index.html', import.meta.url), 'utf8'), marker);
}
assert.equal((await get('/__cs2/scene', { Origin: 'https://example.org' })).status, 403);
assert.equal((await get('/__cs2/blocks/-1')).status, 404);
assert.equal((await get('/__cs2/pak01_dir.vpk')).status, 404);

const response = await get('/__cs2/scene');
assert.equal(response.headers.get('cache-control'), 'no-store');
assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
const scene = await response.json();
const { textures, materials, draws, sizes, vertices, indices, lightmaps, sun } = scene;
assert.equal(scene.version, 1);
assert.equal(textures[scene.sky].layers, 6);
assert.ok(scene.skyExposure > 0);
assert.equal(lightmaps.length, 3);
assert.equal(textures[lightmaps[0]].format, 'bc6h-rgb-ufloat');
const volume = textures[scene.probeShadow];
assert.equal(textures[scene.probeLight].layers, 6 * volume.layers);
assert.ok(scene.probes.length > 0 && scene.probes.length <= 64);
for (const p of scene.probes) {
  assert.equal(p.length, 16);
  for (const [i, extent] of [volume.width, volume.height, volume.layers].entries()) {
    assert.ok(p[i] < p[4 + i]);
    assert.ok(p[8 + i] > 0 && p[12 + i] >= 0 && p[8 + i] + p[12 + i] <= extent);
  }
}
assert.ok(sun.channel >= 0 && sun.channel < 4 && sun.brightness > 0);
assert.ok(Math.abs(Math.hypot(...sun.direction) - 1) < .001);
assert.ok(materials.some((m) => m.color2 >= 0 && m.mask >= 0));
for (const m of materials) {
  assert.equal(m.parameters.length, 16);
  assert.ok(m.parameters.every(Number.isFinite));
  assert.ok(textures[m.color]);
  for (const id of [m.normal, m.ao, m.color2, m.normal2, m.ao2, m.mask, m.tintMask, m.metal])
    assert.ok(id === -1 || textures[id]);
}
const ends = sizes.map(() => 0);
for (const { block, offset, levels, format, width, height, layers } of textures) {
  assert.equal(ends[block], offset);
  const bytes = format === 'rgba8unorm' ? 4 : /^bc[14]/.test(format) ? .5 : 1;
  for (const [mip, size] of levels.entries()) {
    assert.equal(size, (width >> mip) * (height >> mip) * layers * bytes);
    ends[block] += size;
  }
}

let total = 0;
for (const draw of draws.sort((a, b) => a.first - b.first)) {
  assert.ok(materials[draw.material]);
  assert.ok(scene.probes[draw.probe]);
  assert.equal(draw.first, total);
  assert.equal(draw.count % 3, 0);
  assert.ok(draw.bounds.every(Number.isFinite));
  total += draw.count;
}
assert.equal(total, scene.indexCount);
let lit = 0, count = 0;
for (const [i, size] of sizes.entries()) {
  const block = await get('/__cs2/blocks/' + i);
  assert.equal(Number(block.headers.get('content-length')), size);
  const bytes = await block.arrayBuffer();
  assert.equal(bytes.byteLength, size);
  if (vertices.includes(i)) {
    assert.equal(size % 40, 0);
    const data = new DataView(bytes);
    for (let j = 0; j < size; j += 40) {
      count++;
      if (data.getUint8(j + 35) && data.getUint32(j + 28, true)) lit++;
    }
  } else if (indices.includes(i)) {
    for (const index of new Uint32Array(bytes))
      if (index >= scene.vertexCount) assert.fail('Vertex index outside the map');
  } else {
    assert.equal(ends[i], size);
  }
}
assert.equal(count, scene.vertexCount);
assert.equal(indices.reduce((n, i) => n + sizes[i], 0), total * 4);
assert.ok(lit > 0);
console.log('Dust II checked', total / 3, 'triangles,', lit, 'lightmapped vertices,',
  materials.length, 'materials and', textures.length, 'textures.');

assert.equal((await get('/__cs2/players/scene', { Origin: 'https://example.org' })).status, 403);
assert.equal((await get('/__cs2/players/blocks/-1')).status, 404);
const agents = await (await get('/__cs2/players/scene')).json();
assert.equal(agents.version, 1);
assert.deepEqual(agents.models.map((m) => m.side), [2, 3]);
const blocks = [];
for (const [i, size] of agents.sizes.entries()) {
  const block = await get('/__cs2/players/blocks/' + i);
  assert.equal(block.headers.get('cache-control'), 'no-store');
  blocks.push(Buffer.from(await block.arrayBuffer()));
  assert.equal(blocks[i].length, size);
}
const join = (ids) => Buffer.concat(ids.map((id) => blocks[id]));
const data = join(agents.poses);
const poses = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
assert.equal(poses.length, agents.poseFloats);
assert.ok(poses.every(Number.isFinite));
const animator = new Animator(agents, poses);
const verts = join(agents.vertices), faces = join(agents.indices);
assert.equal(verts.length, agents.vertexCount * 36);
assert.equal(faces.length, agents.indexCount * 4);
for (const clip of Object.values(agents.clips)) {
  assert.ok(clip.frames >= 1 && clip.duration > 0 && clip.start >= 0);
  assert.ok(clip.start + clip.frames * agents.trackCount * 8 <= poses.length);
}
for (const rig of agents.models) {
  assert.equal(rig.parents.length * 16, rig.inverse.length);
  for (const [i, parent] of rig.parents.entries()) {
    assert.ok(parent >= -1 && parent < i);
    assert.ok(rig.track[i] >= -1 && rig.track[i] < agents.trackCount);
  }
  for (const draw of rig.draws) {
    const mat = agents.materials[draw.material];
    for (const id of [mat.color, mat.normal, mat.ao, mat.metal]) assert.ok(agents.textures[id]);
    for (let n = draw.first; n < draw.first + draw.count; n++) {
      const i = faces.readUInt32LE(n * 4) * 36;
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        assert.ok(verts[i + 28 + k] < rig.parents.length);
        sum += verts[i + 32 + k];
      }
      assert.ok(Math.abs(sum - 255) <= 2);
    }
  }
  const p = { id: '9', hp: 100, side: rig.side, x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const sample = (time, state) => {
    const out = new Float32Array(animator.joints * 16);
    animator.pose(out, 0, rig, { ...p, ...state }, p, 1 / 64, time);
    assert.ok(out.every(Number.isFinite));
    return out;
  };
  const head = rig.track.indexOf(7) * 16 + 14;
  const idle = sample(3, {});
  assert.ok(animator.world[head] > 57 && animator.world[head] < 72);
  assert.notDeepEqual(idle, sample(4, {}));
  sample(3, { crouched: true });
  assert.ok(animator.world[head] > 39 && animator.world[head] < 54);
  const run = sample(3, { x: 3 });
  assert.notDeepEqual(run, sample(3.25, { x: 3 }));
  assert.deepEqual(run, sample(3, { x: 3 }), 'Seeking must reproduce the same skinning transforms');
}
console.log('Verified both player rigs, joint weights, seeking and', Object.keys(agents.clips).length, 'animation clips.');
