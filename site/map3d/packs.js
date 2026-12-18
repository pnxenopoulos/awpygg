// The pack format is independent of the CS2 build and embedded scene versions.
const packVersion = 1;
const widths = { planes32: 32, planes36: 36, planes40: 40, predict36: 36, predict40: 40, delta32: 4 };

export function decodeBlock(input, codec) {
  if (codec === 'raw') return input;
  const half = codec === 'split8' ? 1 : codec === 'split16' ? 2 : 0;
  if (half) {
    if (input.byteLength % (8 * half)) throw Error('Misaligned texture block.');
    const src = new Uint32Array(input), dst = new Uint32Array(src.length);
    const mid = src.length / 2;
    for (let i = 0; i < mid; i += half) {
      for (let j = 0; j < half; j++) {
        dst[2 * i + j] = src[i + j];
        dst[2 * i + half + j] = src[mid + i + j];
      }
    }
    return dst.buffer;
  }
  const stride = widths[codec];
  if (!Number.isInteger(stride) || input.byteLength % stride) throw Error('Invalid geometry block.');
  const count = input.byteLength / stride;
  const src = new Uint8Array(input), dst = new Uint8Array(src.length);
  for (let lane = 0; lane < stride; lane++) {
    const start = lane * count;
    for (let i = 0; i < count; i++) dst[i * stride + lane] = src[start + i];
  }
  // Predict integer bit patterns so even signed zeros and subnormals survive.
  const words = new Uint32Array(dst.buffer);
  const columns = codec === 'delta32' ? 1 : codec.startsWith('predict') ? 5 : 0;
  for (let c = 0; c < columns; c++) {
    let last = 0;
    for (let i = c; i < words.length; i += stride / 4) {
      const v = words[i];
      last = (last + ((v >>> 1) ^ -(v & 1))) >>> 0;
      words[i] = last;
    }
  }
  return dst.buffer;
}

async function unpack(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export async function openPack(buffer, id, version) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x41574747 || view.getUint32(4, true) !== packVersion) throw Error('Invalid pack.');
  let pos = 8;
  function frame() {
    const length = view.getUint32(pos, true);
    pos += 4;
    if (pos + length > buffer.byteLength) throw Error('Truncated 3D pack.');
    const bytes = new Uint8Array(buffer, pos, length);
    pos += length;
    return bytes;
  }
  const header = JSON.parse(new TextDecoder().decode(await unpack(frame())));
  const { scene, codecs } = header;
  if (header.id !== id || header.clientVersion !== version || scene.sizes.length !== codecs.length)
    throw Error('Incompatible 3D pack.');
  const frames = codecs.map(frame);
  if (pos !== buffer.byteLength) throw Error('Unexpected trailing pack data.');
  // Keep the compressed buffers out of the scene retained by the renderer.
  return { scene, readBlock: async (i) => decodeBlock(await unpack(frames[i]), codecs[i]) };
}

async function valid(bytes, pack) {
  if (bytes.byteLength !== pack.bytes) return false;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === pack.sha256;
}

async function cached(pack, cache) {
  const prefix = new URL('/__awpy_pack/' + pack.file + '/', location.origin).href;
  const key = prefix + pack.sha256;
  const entry = { pack, prefix, key };
  try {
    const hit = await cache?.match(key);
    if (hit) {
      const bytes = await hit.arrayBuffer();
      if (await valid(bytes, pack)) entry.bytes = bytes;
      else await cache.delete(key);
    }
  } catch { /* A failed cache read counts as a missing pack. */ }
  return entry;
}

async function download(base, { pack, prefix, key }, cache, signal, progress) {
  signal.throwIfAborted();
  const url = new URL(pack.file, base);
  const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit' });
  if (!response.ok) throw Error('3D pack unavailable.');
  const reader = response.body.getReader();
  const result = new Uint8Array(pack.bytes);
  let received = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (received + value.length > result.length) {
      await reader.cancel();
      throw Error('3D pack checksum mismatch.');
    }
    result.set(value, received);
    received += value.length;
    progress(value.length);
  }
  if (received !== result.length) throw Error('3D pack checksum mismatch.');
  const bytes = result.buffer;
  if (!await valid(bytes, pack)) throw Error('3D pack checksum mismatch.');
  signal.throwIfAborted();
  if (cache) {
    try {
      await cache.put(key, new Response(bytes));
      for (const request of await cache.keys()) {
        if (request.url.startsWith(prefix) && request.url !== key) await cache.delete(request);
      }
    } catch { /* Storage pressure should not prevent playback. */ }
  }
  return bytes;
}

// Inspect both files before asking. A corrupt file needs the same consent as a cache miss.
export async function loadPacks(manifest, map, signal, confirm, progress) {
  const response = await fetch(manifest, { signal, cache: 'no-cache', credentials: 'omit' });
  if (!response.ok) throw Error('3D catalog unavailable.');
  const { format, packs } = await response.json();
  if (format !== `awpack-v${packVersion}`) throw Error('Unsupported 3D catalog.');
  const ids = [map, 'players'];
  for (const id of ids) {
    const pack = packs[id];
    if (!pack || pack.file !== `${id}.v${packVersion}.awpack` || !/^[a-f0-9]{64}$/.test(pack.sha256) ||
        !Number.isSafeInteger(pack.bytes) || pack.bytes <= 0 || pack.bytes > 512 * 2 ** 20 ||
        !Number.isSafeInteger(pack.clientVersion) || pack.clientVersion !== packs.players?.clientVersion)
      throw Error('Missing or mismatched 3D pack.');
  }
  let cache;
  try {
    cache = await caches.open(`awpy-packs-v${packVersion}`);
  } catch { /* CacheStorage may be disabled. */ }
  const entries = await Promise.all(ids.map((id) => cached(packs[id], cache)));
  signal.throwIfAborted();
  const missing = entries.map((entry) => entry.bytes ? 0 : entry.pack.bytes);
  const total = missing[0] + missing[1];
  if (total && !await confirm(...missing)) return null;
  signal.throwIfAborted();
  let received = 0;
  const report = (count) => {
    received += count;
    if (!signal.aborted) progress?.(received, total);
  };
  if (total) report(0);
  return Promise.all(entries.map(async (entry, i) => {
    const bytes = entry.bytes ?? await download(response.url, entry, cache, signal, report);
    signal.throwIfAborted();
    return openPack(bytes, ids[i], entry.pack.clientVersion);
  }));
}
