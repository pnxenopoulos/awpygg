import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { decodeBlock, loadPacks, openPack } from '../dist/map3d/packs.js';

const bytes = (array) => Uint8Array.from(array).buffer;
const buffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const words = (array) => new Uint32Array(array).buffer;
function planes(input, width) {
  const src = new Uint8Array(input), dst = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++)
    dst[(i % width) * (src.length / width) + Math.floor(i / width)] = src[i];
  return dst.buffer;
}
for (const width of [8, 16]) {
  const src = Uint8Array.from({ length: 3 * width }, (_, i) => i);
  const halves = [0, 1].flatMap((i) => [...src.filter((_, j) => j % width < width / 2 ? !i : i)]);
  assert.deepEqual(decodeBlock(bytes(halves), 'split' + width), src.buffer);
}
for (const width of [32, 36, 40]) {
  const raw = bytes(Array.from({ length: 3 * width }, (_, i) => i));
  assert.deepEqual(decodeBlock(planes(raw, width), 'planes' + width), raw);
  if (width === 32) continue;
  const tail = Array.from({ length: width / 4 - 5 }, (_, i) => i + 70);
  const packed = words([0, 2, 4, 0xffffffff, 1, ...tail, 1, 1, 4, 0xffffffff, 4, ...tail]);
  const expected = words([0, 1, 2, 0x80000000, 0xffffffff, ...tail, 0xffffffff, 0, 4, 0, 1, ...tail]);
  assert.deepEqual(decodeBlock(planes(packed, width), 'predict' + width), expected);
}
assert.deepEqual(decodeBlock(planes(words([0, 4, 1, 2]), 4), 'delta32'), words([0, 2, 1, 2]));
assert.throws(() => decodeBlock(bytes([0]), 'predict36'));
assert.throws(() => decodeBlock(bytes([]), 'unknown'));

function frame(content) {
  const compressed = gzipSync(content), length = Buffer.alloc(4);
  length.writeUInt32LE(compressed.length);
  return Buffer.concat([length, compressed]);
}
const packs = {}, files = new Map(), stored = new Map(), downloads = [];
for (const id of ['de_dust2', 'de_mirage', 'players']) {
  const header = { id, clientVersion: 1, scene: { sizes: [3] }, codecs: ['raw'] };
  const pack = Buffer.concat([Buffer.from('AWGG'), Buffer.from([1, 0, 0, 0]),
    frame(JSON.stringify(header)), frame(bytes([1, 2, 3]))]);
  const file = id + '.v1.awpack';
  files.set(file, pack);
  const sha256 = createHash('sha256').update(pack).digest('hex');
  packs[id] = { file, sha256, bytes: pack.length, clientVersion: 1 };
}
const dust = files.get(packs.de_dust2.file);
const wrongVersion = Buffer.from(dust);
wrongVersion.writeUInt32LE(2, 4);
await assert.rejects(openPack(buffer(wrongVersion), 'de_dust2', 1), /Invalid pack/);
await assert.rejects(openPack(buffer(dust), 'players', 1));
await assert.rejects(openPack(buffer(dust.subarray(0, -1)), 'de_dust2', 1));
await assert.rejects(openPack(buffer(Buffer.concat([dust, Buffer.alloc(1)])), 'de_dust2', 1));

const origin = 'https://awpy.test', url = origin + '/v1/1/manifest.json';
globalThis.location = { origin };
globalThis.fetch = async (input) => {
  if (input === url) return { ok: true, url, json: () => ({ format: 'awpack-v1', packs }) };
  assert.equal(input.origin, origin);
  assert.ok(input.pathname.startsWith('/v1/1/'));
  const file = input.pathname.split('/').pop();
  downloads.push(file);
  return new Response(files.get(file));
};
const cacheNames = new Set();
globalThis.caches = {
  open: async (name) => {
    cacheNames.add(name);
    return {
      match: async (key) => stored.has(key) ? new Response(stored.get(key)) : undefined,
      put: async (key, response) => stored.set(key, await response.arrayBuffer()),
      delete: async (key) => stored.delete(key),
      keys: async () => [...stored.keys()].map((url) => ({ url })),
    };
  },
};
const prompts = [], progress = [];
const load = (map, allow = true, signal = new AbortController().signal) =>
  loadPacks(url, map, signal, (...sizes) => {
    prompts.push(sizes);
    return allow;
  }, (received, total) => progress.push([received, total]));
const sizes = [packs.de_dust2.bytes, packs.players.bytes];
const total = sizes[0] + sizes[1];
assert.equal(await load('de_dust2', false), null);
assert.deepEqual(prompts, [sizes]);
assert.deepEqual(downloads, []);
assert.deepEqual(progress, []);
const [scene, players] = await load('de_dust2');
assert.deepEqual([...cacheNames], ['awpy-packs-v1']);
assert.deepEqual(await scene.readBlock(0), bytes([1, 2, 3]));
assert.deepEqual(await players.readBlock(0), bytes([1, 2, 3]));
assert.deepEqual(progress[0], [0, total]);
assert.deepEqual(progress.at(-1), [total, total]);
assert.ok(progress.every(([n, size], i) => size === total && (!i || n >= progress[i - 1][0])));
assert.equal(downloads.length, 2);
// A verified pair needs neither a prompt nor a network download.
await load('de_dust2');
assert.deepEqual(prompts, [sizes, sizes]);
assert.equal(downloads.length, 2);
assert.equal(await load('de_mirage', false), null);
assert.deepEqual(prompts.at(-1), [packs.de_mirage.bytes, 0]);
assert.equal(downloads.length, 2);
const damaged = [...stored.keys()].find((key) => key.endsWith(packs.de_dust2.sha256));
stored.set(damaged, new ArrayBuffer(dust.length));
assert.equal(await load('de_dust2', false), null);
assert.deepEqual(prompts.at(-1), [sizes[0], 0]);
assert.equal(downloads.length, 2);
await load('de_dust2');
assert.equal(downloads.length, 3);
assert.deepEqual(progress.at(-1), [sizes[0], sizes[0]]);
const controller = new AbortController();
await assert.rejects(loadPacks(url, 'de_mirage', controller.signal, () => {
  controller.abort();
  return true;
}), { name: 'AbortError' });
assert.equal(downloads.length, 3);
await assert.rejects(load('de_unknown'));
packs.players.clientVersion++;
await assert.rejects(load('de_dust2'), /mismatched/);
packs.players.clientVersion--;
globalThis.caches.open = async () => { throw Error('No storage'); };
await load('de_dust2');
assert.deepEqual(prompts.at(-1), sizes);
assert.equal(downloads.length, 5);
files.set(packs.de_mirage.file, dust);
await assert.rejects(load('de_mirage'), /checksum/);
console.log('Verified v1 packs, download consent, progress, checksums, cache reuse and recovery.');
