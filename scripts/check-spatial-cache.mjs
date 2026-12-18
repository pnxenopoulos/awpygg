import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import catalog from '../dist/assets/spatial/maps.js';
import { mapAssets } from '../dist/spatial.js';

// Exercise the built worker's loader without a browser or external requests.
const stored = new Map();
const downloads = [];
globalThis.fetch = async (url) => {
  downloads.push(url);
  return new Response(await readFile(new URL(url)));
};
globalThis.caches = {
  open: async () => ({
    match: async (url) => stored.has(url) ? new Response(stored.get(url)) : undefined,
    put: async (url, res) => stored.set(url, await res.arrayBuffer()),
    keys: async () => [...stored.keys()].map((url) => ({ url })),
    delete: async (request) => stored.delete(request.url),
  }),
};

const first = await mapAssets(catalog, 'de_mirage');
assert.ok(first.every((bytes) => bytes.length > 0));
assert.equal(downloads.length, 2);
assert.equal(stored.size, 2);
assert.deepEqual(await mapAssets(catalog, 'maps/de_mirage.vpk'), first);
assert.equal(downloads.length, 2, 'A warm replay should make no binary requests');

// An old entry and a valid gzip file with the wrong contents must both be repaired.
const nav = downloads.find((url) => url.includes('.nav.'));
const mesh = downloads.find((url) => url.includes('.mesh.'));
stored.set(nav.replace(catalog.de_mirage.nav, 'old'), stored.get(nav));
stored.set(nav, stored.get(mesh));
assert.deepEqual(await mapAssets(catalog, 'de_mirage'), first);
assert.deepEqual(downloads.slice(2), [nav]);
assert.equal(stored.size, 2);

// Storage may be unavailable or full. Neither condition should break playback.
globalThis.caches.open = async () => { throw Error('Storage disabled'); };
assert.deepEqual(await mapAssets(catalog, 'de_mirage'), first);
globalThis.caches.open = async () => ({
  match: async () => undefined,
  put: async () => { throw Error('Quota exceeded'); },
});
assert.deepEqual(await mapAssets(catalog, 'de_mirage'), first);
downloads.length = 0;
assert.ok((await mapAssets(catalog, 'de_ancient_night')).every((file) => !file.length));
assert.equal(downloads.length, 0);
console.log('Verified map reuse, cache repair, unavailable storage and unsupported maps.');
