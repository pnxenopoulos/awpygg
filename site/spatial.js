// Inverse of scripts/build-spatial.py. Restore the original AWMH buffer so
// WASM plant support and the 3D renderer can share it without quantization.
function restoreMesh(packed) {
  const header = new DataView(packed.buffer);
  const vertices = header.getUint32(8, true);
  const triangles = header.getUint32(12, true);
  if (header.getUint32(0) !== 0x41574d48 || header.getUint32(4, true) !== 1 ||
      packed.length !== 16 + 12 * (vertices + triangles))
    throw Error('Invalid packed mesh');
  const bytes = new Uint8Array(packed.length);
  bytes.set(packed.subarray(0, 16));
  const split = 16 + 12 * vertices;
  let cursor = 16;
  function interleave(start, end, stride) {
    for (let lane = 0; lane < stride; lane++)
      for (let i = start + lane; i < end; i += stride) bytes[i] = packed[cursor++];
  }
  interleave(16, split, 12);
  interleave(split, bytes.length, 4);
  const indices = new Uint32Array(bytes.buffer, split);
  let last = 0;
  for (let i = 0; i < indices.length; i++) {
    const value = indices[i];
    last += (value >>> 1) ^ -(value & 1);
    indices[i] = last;
  }
  return bytes;
}

export async function decodeAsset(response, kind, hash) {
  if (!response.ok) throw Error('Map asset unavailable');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const packed = new Uint8Array(await new Response(stream).arrayBuffer());
  const bytes = kind === 'mesh' ? restoreMesh(packed) : packed;
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const actual = Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('');
    if (actual !== hash) throw Error('Map asset checksum mismatch');
  }
  return bytes;
}

async function loadAsset(map, kind, hash) {
  const prefix = new URL('./assets/spatial/' + map + '.' + kind + '.', import.meta.url).href;
  const url = prefix + 'v1.' + hash + '.bin';
  let cache, hit;
  try {
    cache = await caches.open('awpy-spatial-v1');
    hit = await cache.match(url);
    if (hit) return await decodeAsset(hit, kind, hash);
  } catch {
    // Storage can be disabled. Retry a corrupt entry directly from the host.
  }
  const response = await fetch(url, { cache: hit ? 'reload' : 'default' });
  const copy = cache && response.ok ? response.clone() : null;
  const bytes = await decodeAsset(response, kind, hash);
  if (copy) {
    try {
      // Finish writing before the one-shot demo worker exits. Keep unrelated maps.
      await cache.put(url, copy);
      for (const key of await cache.keys()) {
        if (key.url.startsWith(prefix) && key.url !== url) await cache.delete(key);
      }
    } catch {
      // A full cache must not prevent opening the replay.
    }
  }
  return bytes;
}

export function mapAssets(catalog, name) {
  const map = name.split('/').pop().replace(/\.vpk$/i, '');
  return Promise.all(['nav', 'mesh'].map(async (kind) => {
    if (!Object.hasOwn(catalog, map)) return new Uint8Array();
    try {
      return await loadAsset(map, kind, catalog[map][kind]);
    } catch (error) {
      console.warn('Unavailable ' + kind + ' data for ' + map, error);
      return new Uint8Array();
    }
  }));
}
