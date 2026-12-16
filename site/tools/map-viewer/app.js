import { prettyMap } from '../../replay.js';
import { MapViewer } from '../../map3d/viewer.js';

const viewer = new MapViewer(document.querySelector('.scene'));
const picker = document.getElementById('map');
window.addEventListener('hashchange', () => viewer.flyTo(location.hash.slice(1)));
let request;

async function asset(path, signal) {
  const response = await fetch('../../assets/' + path, { signal });
  if (!response.ok) throw Error('Map data unavailable. Try reloading the page.');
  return response;
}

async function start() {
  viewer.status('Loading map list…');
  const [spatial, radars] = await Promise.all(
    ['spatial/maps.json', 'game/maps.json'].map(async (path) => (await asset(path)).json()),
  );
  const maps = Object.keys(spatial).filter((key) => spatial[key].includes('.mesh'));
  if (!maps.length) throw Error('No 3D maps are available.');
  const requested = new URL(location.href).searchParams.get('map');
  const selected = maps.includes(requested) ? requested : 'de_dust2';
  for (const map of maps.sort((a, b) => prettyMap(a).localeCompare(prettyMap(b)))) {
    picker.add(new Option(prettyMap(map), map, false, map === selected));
  }
  picker.disabled = false;
  picker.onchange = async () => {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const map = picker.value;
    const url = new URL(location.href);
    if (url.searchParams.has('map') && url.searchParams.get('map') !== map) url.hash = '';
    url.searchParams.set('map', map);
    history.replaceState(null, '', url);
    viewer.clear('Loading ' + prettyMap(map) + '…');
    try {
      const response = await asset('spatial/' + encodeURIComponent(map) + '.mesh.gz', signal);
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      const buffer = await new Response(stream).arrayBuffer();
      if (signal.aborted) return;
      await viewer.load(buffer, radars[map], map);
      if (!signal.aborted) viewer.flyTo(url.hash.slice(1));
    } catch (error) {
      if (!signal.aborted) viewer.status(error.message);
    }
  };
  await picker.onchange();
}

start().catch((error) => viewer.status(error.message));
