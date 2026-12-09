import init, { Demo } from './pkg/awpygg.js';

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

self.onmessage = async ({ data: file }) => {
  let demo;
  let firstTick = 0,
    lastTick = 0;
  function onProgress({ detail }) {
    if (detail.stage === 'utility') report('Tracking grenade trajectories…', 2);
    if (detail.stage === 'events')
      report('Locating round effects and scores…', 3);
    if (detail.stage === 'frames') {
      const fraction = Math.max(
        0,
        Math.min(
          1,
          (detail.tick - firstTick) / Math.max(1, lastTick - firstTick),
        ),
      );
      report(
        'Decoding player positions · ' + Math.floor(fraction * 100) + '%',
        4 + fraction,
      );
    }
  }
  self.addEventListener('awpygg-progress', onProgress);
  try {
    const [, buffer] = await Promise.all([init(), file.arrayBuffer()]);
    report('Reading rounds and player statistics…', 1);
    demo = new Demo(new Uint8Array(buffer));
    report('Loading map data for plant support…', 1);
    let assets;
    try {
      assets = await mapAssets(demo.map_name());
    } catch {
      // Awpy assigns an uncontested plant to its planter when map data is missing.
      assets = [new Uint8Array(), new Uint8Array()];
    }
    const metadata = JSON.parse(demo.index_with_map(...assets));
    metadata.plantSupportAvailable = assets.every((file) => file.length > 0);
    assets = null;
    const first = metadata.rounds[0];
    firstTick = first.start_tick ?? first.freeze_end_tick ?? 0;
    lastTick = metadata.rounds.at(-1).end_tick;
    report('Decoding player positions…', 4);
    const frames = demo.frames();
    report('Opening the replay…', 5);
    self.postMessage({ metadata, frames: frames.buffer }, [frames.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error?.message ?? error) });
  } finally {
    self.removeEventListener('awpygg-progress', onProgress);
    demo?.free();
    self.close();
  }
};
