import init, { DemoBuffer } from './pkg/awpygg.js';

function report(status, progress) {
  self.postMessage({ status, progress });
}

// Only public map assets are fetched. Demo bytes stay in this worker.
async function mapAssets(map) {
  const base = './assets/spatial/';
  const catalog = await fetch(base + 'maps.json');
  if (!catalog.ok) throw Error('Map catalog unavailable');
  const maps = await catalog.json();
  const suffixes = Object.hasOwn(maps, map) ? maps[map] : [];
  const load = async (suffix) => {
    if (!suffixes.includes(suffix)) return new Uint8Array();
    const res = await fetch(base + encodeURIComponent(map) + suffix + '.gz');
    if (!res.ok) throw Error('Map asset unavailable');
    const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  return Promise.all(
    ['.nav', '.mesh'].map((suffix) =>
      load(suffix).catch(() => new Uint8Array()),
    ),
  );
}

// A file-sized ArrayBuffer plus a second copy inside WASM can exhaust the tab
// on long demos. Keep just the current stream chunk alongside the Rust input.
async function readDemo(file) {
  if (file.size > 0x7fffffff)
    throw Error('This recording exceeds the 2 GiB WebAssembly buffer limit.');
  const wasm = await init();
  const input = new DemoBuffer(file.size);
  const stream = file.stream();
  let reader, scratch;
  try {
    reader = stream.getReader({ mode: 'byob' });
    scratch = new Uint8Array(1024 * 1024);
  } catch {
    // Some browsers still return a default stream for File objects.
    reader = stream.getReader();
  }
  try {
    const bytes = new Uint8Array(wasm.memory.buffer, input.offset(), file.size);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read(scratch);
      if (done) break;
      bytes.set(value, offset);
      offset += value.length;
      if (scratch) scratch = new Uint8Array(value.buffer);
    }
    if (offset !== file.size) throw Error('Incomplete demo file.');
  } catch (error) {
    input.free();
    throw error;
  } finally {
    reader.releaseLock();
  }
  return input.open();
}

self.onmessage = async ({ data: file }) => {
  let firstTick = 0,
    lastTick = 0;
  function onProgress({ detail: { stage, tick } }) {
    if (stage === 'utility') report('Tracking grenade trajectories…', 1.5);
    if (stage === 'events') report('Finding grenade detonations…', 2.25);
    if (stage === 'effects')
      report('Reading scores, effects and bomb timers…', 3);
    if (stage === 'start') firstTick = tick;
    if (stage === 'end') lastTick = tick;
    if (stage === 'frames') {
      const fraction = Math.max(
        0,
        Math.min(1, (tick - firstTick) / Math.max(1, lastTick - firstTick)),
      );
      report(
        'Decoding player positions · ' + Math.floor(fraction * 100) + '%',
        3.5 + 1.35 * fraction,
      );
    }
    if (stage === 'stats') report('Calculating player statistics…', 4.9);
  }
  self.addEventListener('awpygg-progress', onProgress);
  try {
    const demo = await readDemo(file);
    report('Loading map data for plant support…', 0.35);
    let assets;
    try {
      assets = await mapAssets(demo.map_name());
    } catch {
      // Awpy assigns an uncontested plant to its planter when map data is missing.
      assets = [new Uint8Array(), new Uint8Array()];
    }
    report('Reading rounds and player statistics…', 0.5);
    const metadata = JSON.parse(demo.index_with_map(...assets));
    metadata.plantSupportAvailable = assets.every((file) => file.length > 0);
    // Reuse the decompressed mesh in the optional 3D view, without copying it.
    const mesh = assets[1].buffer;
    assets = null;
    const frames = demo.frames();
    report('Opening the replay…', 5);
    self.postMessage({ metadata, frames: frames.buffer, mesh }, [frames.buffer, mesh]);
  } catch (error) {
    self.postMessage({ error: String(error?.message ?? error) });
  } finally {
    self.removeEventListener('awpygg-progress', onProgress);
    self.close();
  }
};
