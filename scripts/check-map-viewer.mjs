import assert from 'node:assert/strict';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import catalog from '../dist/assets/spatial/maps.js';
import { decodeAsset } from '../site/spatial.js';
import { Frames } from '../site/replay.js';
import { inventoryItems } from '../site/map3d/player-hud.js';
import { drawCone, lowerFloor, radarImage, radarPoint } from '../site/radar.js';
import { fieldOfView } from '../site/fov.js';
import { Figures } from '../site/map3d/players.js';
import { particles } from '../site/map3d/particles.js';
import { itemName, motion, motionHistory, viewAction } from '../site/map3d/animation.js';
import {
  decodeMesh, mapBounds, overview, pickSurface, playerView, project, projection, radians,
} from '../site/map3d/scene.js';

const asset = (name) => readFile(new URL('../dist/assets/' + name, import.meta.url));
const maps = JSON.parse(await asset('game/maps.json'));
const names = Object.keys(catalog);
assert.deepEqual(names, [
  'de_ancient', 'de_anubis', 'de_cache', 'de_cbble', 'de_dust2', 'de_inferno',
  'de_mirage', 'de_nuke', 'de_overpass', 'de_train', 'de_vertigo',
]);
const packMaps = await readFile(new URL('./awpack/maps.txt', import.meta.url), 'utf8');
assert.deepEqual(packMaps.trim().split(/\s+/), names, 'Pack exporter and viewer map lists must agree');
const files = await readdir(new URL('../dist/assets/spatial/', import.meta.url));
assert.equal(files.length, 1 + 2 * names.length);
const summary = ['### Replay map downloads', '', '| Map | Navigation | Geometry | Total |', '| --- | ---: | ---: | ---: |'];
const mib = (n) => (n / 1048576).toFixed(2) + ' MiB';
let total = 0;
async function checkFile(map, kind) {
  const hash = catalog[map][kind];
  const file = await asset('spatial/' + map + '.' + kind + '.v1.' + hash + '.bin');
  const bytes = await decodeAsset(new Response(file), kind, hash);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, map + ' ' + kind);
  return { size: file.length, bytes };
}
// The main radar and clickable minimap share a north-up overview.
const dust = maps.de_dust2;
assert.deepEqual(radarPoint(dust, dust.pos_x, dust.pos_y), [0, 0]);
assert.deepEqual(radarPoint(dust, dust.pos_x + 512 * dust.scale, dust.pos_y - 512 * dust.scale), [.5, .5]);
assert.equal(lowerFloor(dust, -600), false);
assert.equal(lowerFloor(maps.de_nuke, -496), true);
assert.equal(lowerFloor(maps.de_nuke, -495), false);
assert.equal(radarImage('de_nuke', true), './assets/game/radars/de_nuke_lower.png');
for (const map of names) {
  const nav = await checkFile(map, 'nav');
  const geometry = await checkFile(map, 'mesh');
  const size = nav.size + geometry.size;
  summary.push('| ' + [map, mib(nav.size), mib(geometry.size), mib(size)].join(' | ') + ' |');
  total += size;
  assert.ok(size <= 4 * 1048576, map + ' exceeds 4 MiB for a cold replay');
  const mesh = decodeMesh(geometry.bytes.buffer);
  const bounds = mapBounds(mesh.vertices, maps[map]);
  assert.ok(bounds.low < bounds.high);
  for (const aspect of [.6, 1.85]) {
    const camera = overview(bounds, aspect);
    const matrix = projection(camera, aspect, bounds.span);
    assert.equal(camera.distance, 0, 'Free flight rotates at the camera position');
    const [x, y, z] = bounds.center;
    const center = project(matrix, { x, y, z });
    assert.ok(Math.abs(center[0] - .5) < 1e-5 && center[1] > .4 && center[1] < .5, map);
    for (const dx of [-.5, .5]) for (const dy of [-.5, .5]) {
      const corner = project(matrix, { x: x + dx * bounds.span, y: y + dy * bounds.span, z });
      assert.ok(corner && corner[1] < .92, map);
    }
  }
}

assert.ok(total <= 24 * 1048576, 'Map downloads exceed 24 MiB across the site');
summary.push('', 'All map binaries total ' + mib(total) + '. Each demo needs only its own map.', '');
console.log(summary.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');

// Two overlapping triangles. Lowering the ceiling makes the second floor pickable.
const geometry = new ArrayBuffer(16 + 6 * 12 + 2 * 12);
const header = new DataView(geometry);
header.setUint32(0, 0x41574d48);
header.setUint32(4, 1, true);
header.setUint32(8, 6, true);
header.setUint32(12, 2, true);
const coords = new Float32Array(geometry, 16, 18);
coords.set([-20, -20, 15, 20, -20, 15, 0, 20, 15, -20, -20, 2, 20, -20, 2, 0, 20, 2]);
const indices = new Uint32Array(geometry, 16 + 6 * 12);
indices.set([0, 1, 2, 3, 5, 4]);
const mesh = decodeMesh(geometry);
const camera = { target: [0, 0, 0], yaw: 0, pitch: Math.PI / 2, distance: 100 };
const pick = (cut) => pickSurface(mesh, camera, .5, .5, 1, cut);
assert.equal(pick(20)[2], 15);
assert.equal(pick(10)[2], 2);
assert.equal(pick(0), null);
assert.throws(() => decodeMesh(geometry.slice(0, 5)));
assert.throws(() => decodeMesh(geometry.slice(0, -4)));
indices[5] = 6;
assert.throws(() => decodeMesh(geometry));
indices[5] = 4;
coords[2] = NaN;
assert.throws(() => decodeMesh(geometry));
coords[2] = 15;
header.setUint32(4, 2, true);
assert.throws(() => decodeMesh(geometry));

// The new frame layout stores centidegrees. Existing 36-byte rows store degrees.
function sample(rowBytes, all = false) {
  const dict = new TextEncoder().encode(JSON.stringify({
    rowBytes, players: [{ name: 'test', id: '42' }], weapons: all ? ['glock'] : [''],
    inventories: all && rowBytes === 38 ? [[[0, 'knife'], [101, 'knife,glock']]] : undefined,
  }));
  const bytes = (6 + rowBytes) * (all ? 2 : 1);
  const buffer = new ArrayBuffer(8 + dict.length + bytes);
  const view = new DataView(buffer);
  view.setUint32(0, dict.length, true);
  view.setUint32(4, bytes, true);
  new Uint8Array(buffer, 8).set(dict);
  const start = 8 + dict.length + 6;
  view.setUint16(start - 2, 1, true);
  view.setUint8(start + 2, 3);
  view.setUint8(start + 3, 100);
  view.setUint8(start + 5, rowBytes === 38 ? 16 | 32 | 64 | 128 : 0);
  view.setInt16(start + 18, rowBytes === 38 ? -8975 : -90, true);
  if (rowBytes === 38) view.setInt16(start + 36, -1375, true);
  if (!all) return new Frames(buffer).read(0)[0];
  const next = start + rowBytes + 6;
  view.setInt32(next - 6, 101, true);
  view.setUint16(next - 2, 1, true);
  view.setUint8(next + 3, 100);
  view.setUint8(start + 5, 0);
  view.setUint8(next + 5, 128);
  return new Frames(buffer);
}
const sequence = sample(38, true);
assert.equal(sequence.inventoryAt(1, '42'), 'knife,glock');
assert.equal(sequence.inventoryAt(0, '42'), 'knife');
assert.equal(sequence.inventoryAt(1, '99'), '');
assert.equal(sample(36, true).inventoryAt(1, '42'), '');
assert.deepEqual(inventoryItems({
  primary: 'awp', secondary: 'glock', weapon: 'flashbang', flags: 2,
  grenades: [0, 2, 0, 0, 0, 0],
}, 'knife,glock,flashbang,awp,taser,smokegrenade'), [
  { item: 'awp', count: 1, active: false },
  { item: 'glock', count: 1, active: false },
  { item: 'knife', count: 1, active: false },
  { item: 'taser', count: 1, active: false },
  { item: 'flashbang', count: 2, active: true },
  { item: 'defuser', count: 1, active: false },
]);
assert.deepEqual(inventoryItems({ weapon: 'glock', flags: 1, grenades: null }), [
  { item: 'glock', count: 1, active: true },
  { item: 'c4', count: 1, active: false },
]);
assert.equal(sequence.actionStart(1, 0, sequence.read(1)[0], 128), 101);
assert.equal(sequence.actionStart(1, 1, sequence.read(1)[0], 128), -Infinity);
const old = playerView(sample(36));
assert.equal(old.pitch, 0);
assert.equal(old.yaw, -Math.PI / 2);
assert.deepEqual(old.target, [0, 0, 64]);
const player = sample(38);
assert.ok(player.walking && player.airborne && player.crouched && player.reloading);
assert.ok(!sample(36).reloading);
assert.equal(itemName({ weapon: 'knife', side: 2 }), 'knife_default_t');
assert.equal(itemName({ weapon: 'knife_widowmaker' }), 'knife_talon');
assert.equal(itemName({ weapon: 'glock' }), 'glock18');
const equipment = {
  idle: { duration: 0 }, draw: { duration: 1 }, fire: { duration: .5 }, reload: { duration: 2 },
};
const timeline = {
  frames: { ticks: [112], actionStart: () => 96 }, index: 0, rate: 64,
  effects: { shotAges: new Map() },
};
const action = (reloading = false) => viewAction(equipment, { id: '7', reloading }, 2, timeline);
assert.equal(action().clip, equipment.draw);
timeline.effects.shotAges.set('7', .1);
assert.deepEqual(action(), { clip: equipment.fire, phase: .2, shot: .1 });
assert.deepEqual(action(true), { clip: equipment.reload, phase: .125 });
timeline.effects.shotAges.set('7', .3);
assert.equal(action().clip, equipment.draw, 'A previous item shot cannot interrupt a draw');

const scene = new Float32Array(44);
scene[35] = 500;
scene[42] = 65;
const smoke = { kind: 'smoke', center: [0, 0, 0], age: 1, remaining: 3 };
const fx = { areas: [smoke], bursts: [] };
assert.equal(particles(scene, fx)[0].data[4], 7, 'A camera inside smoke receives full-screen fog');
scene[40] = 400;
const outside = particles(scene, fx);
assert.ok(outside.length > 1 && outside.every((p) => p.data[4] === 0));
scene[35] = -1;
assert.deepEqual(particles(scene, fx), []);
scene[35] = 500;
assert.deepEqual(particles(scene, fx), outside);
fx.areas = [{ ...smoke, kind: 'fire', cells: [[4, 6, 0], [0, 1, 2]] }];
assert.equal(particles(scene, fx).filter((p) => p.data[4] === 1).length, 2);
assert.ok(!sample(36).walking && !sample(36).airborne);
const standing = { ...player, yaw: 0, flags: 0, crouched: false, airborne: false, walking: false };
const stance = (changes, dt = 1 / 64) => motion({ ...standing, ...changes }, standing, dt);
assert.equal(stance({}), 'rifle/idle');
assert.equal(stance({ x: 3 }), 'rifle/run_n');
assert.equal(stance({ x: 3, yaw: 90 }), 'rifle/run_e');
assert.equal(stance({ y: 3, x: -3 }), 'rifle/run_sw');
assert.equal(stance({ x: 1, y: 1, walking: true }), 'rifle/walk_nw');
assert.equal(stance({ x: 3, walking: true }), 'rifle/walk_n');
assert.equal(stance({ x: 3 }, 1 / 32), 'rifle/walk_n');
assert.equal(stance({ x: 3 }, 0), 'rifle/idle');
assert.equal(stance({ x: 1000 }), 'rifle/idle');
assert.equal(stance({ x: 1, crouched: true }), 'rifle/crouch_n');
assert.equal(stance({ weapon: 'knife', airborne: true }), 'knife/inair_stand');
assert.equal(stance({ weapon: 'p', secondary: 'p', crouched: true }), 'pistol/idle_crouch');
assert.equal(stance({ flags: 8, crouched: true }), 'rifle/defuse_crouch');
const ticks = [200, 201, 202, 203, 204, 205];
const history = motionHistory({ frames: { ticks, read: (i) => i }, index: 5, lo: 2, rate: 64 });
assert.equal(history.elapsed, 1 / 64);
assert.deepEqual(history.history.map((f) => f.players), [3, 2]);
const pov = playerView(player);
assert.equal(pov.pitch, -13.75 * radians);
assert.equal(pov.yaw, -89.75 * radians);
assert.deepEqual(pov.target, [0, 0, 46]);
assert.deepEqual(playerView(standing).target, [0, 0, 64]);
assert.equal(playerView(standing).distance, 0);
// Check the visible half-angle at the lens edge on wide and narrow maps.
assert.equal(pov.fov, 90);
for (const fov of [40, 15, 10]) {
  const effects = { scopes: new Map([[standing.id, fov]]) };
  const scoped = playerView(standing, effects);
  assert.equal(fieldOfView({ id: 'other' }, effects), 90);
  assert.equal(scoped.fov, fov);
  for (const aspect of [1, 4 / 3, 16 / 9]) {
    const matrix = projection(scoped, aspect, 4500);
    const edge = Math.tan(fov * Math.PI / 360);
    assert.ok(Math.abs(matrix[4] * edge + Math.min(1, 4 / 3 / aspect)) < .00001);
  }
  let arc;
  const ctx = {
    beginPath() {}, closePath() {}, moveTo() {}, fill() {}, stroke() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    arc: (...args) => { arc = args; },
  };
  drawCone(ctx, { ...standing, yaw: 90 }, fov, 80, false);
  assert.deepEqual(arc.slice(0, 3), [0, 0, 80]);
  assert.ok(Math.abs((arc[3] + arc[4]) / 2 + Math.PI / 2) < .00001);
  assert.ok(Math.abs((arc[4] - arc[3]) / radians - scoped.fov) < .00001);
}
assert.equal(fieldOfView(player, { scopes: new Map([[player.id, 0]]) }), 90);
const view = projection(old, 1, 4500);
assert.equal(project(view, { x: 0, y: 120, z: 64 }), null);
assert.ok(project(view, { x: -20, y: -120, z: 80 })[0] > .5);
const figures = new Figures();
const build = (person, pov) => figures.build([person], [], 0, pov, 10);
assert.ok(build(player).length > 0);
assert.equal(build(player, player.id).length, 0);
assert.equal(build({ ...player, hp: 0 }).length, 0);
assert.equal(build({ ...player, x: -2147483648 }).length, 0);
assert.equal(build({ ...player, z: 11 }).length, 0);

console.log('Verified ' + names.length + ' 3D maps, cutaways, replay angles and player figures.');
