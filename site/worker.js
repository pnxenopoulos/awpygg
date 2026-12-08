import init, { Demo } from './pkg/awpygg.js';

function report(status, progress) {
  self.postMessage({ status, progress });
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
    const metadata = JSON.parse(demo.index());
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
