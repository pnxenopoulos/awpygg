import { renderMapPicker, toolMaps } from '../map-picker.js';
import { prettyMap } from '../../replay.js';
import { imageBounds } from '../../radar.js';
import {
  colors,
  grenadePaths,
  makePathIcon,
  encodeDrawing,
  decodeDrawing,
  paintStroke,
  markerKinds,
  markerName,
  markerRadius,
  markerUrl,
  paintMarker,
} from './drawing.js';

const $ = (id) => document.getElementById(id);
const canvas = $('board-canvas');
const ctx = canvas.getContext('2d');
const base = document.createElement('canvas');
base.width = base.height = canvas.width;
const background = base.getContext('2d');
const url = new URL(location.href);
const shared = url.searchParams.get('view') === 'image';
const boards = new Map();
const icons = new Map();
const pathIcons = new Map();
let activeMap = 'de_mirage';
let armed = null,
  moving = null,
  selected = -1;
function arm(kind) {
  armed = kind;
  for (const button of $('marker-palette').children)
    button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
  if (kind) {
    const tool = document.querySelector('[name=tool]:checked');
    if (tool) tool.checked = false;
    $('ink').disabled = true;
  }
}
$('editor').addEventListener('change', (e) => {
  if (e.target.name !== 'tool') return;
  arm(null);
  $('ink').disabled = Object.hasOwn(grenadePaths, e.target.value);
  selected = -1;
  if (board) paint();
});
let catalog,
  board,
  image,
  draft,
  pointer,
  ink = 0,
  generation = 0;

function status(text) {
  $('status').textContent = text;
}

for (const [i, [name, color]] of colors.entries()) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'ink';
  input.checked = i === 0;
  input.setAttribute('aria-label', name);
  label.title = name;
  input.onchange = () => {
    ink = i;
  };
  const swatch = document.createElement('span');
  swatch.style.setProperty('--ink', color);
  label.append(input, swatch);
  $('colors').append(label);
}

function controls() {
  $('undo').disabled = !image || !board.undo.length;
  $('redo').disabled = !image || !board.redo.length;
  $('share').disabled = $('download').disabled = !image;
}

function renderBoard(target, preview) {
  target.drawImage(base, 0, 0);
  if (preview && draft) {
    target.save();
    paintStroke(target, draft, pathIcons);
    target.restore();
  }
  for (const [i, marker] of board.markers.entries()) {
    if (preview && moving && i === moving.index) continue;
    paintMarker(target, icons.get(marker.kind), marker);
  }
  if (preview && moving?.point) {
    const {
      kind,
      point: [x, y],
    } = moving;
    paintMarker(target, icons.get(kind), { kind, x, y });
  }
}

function paint() {
  renderBoard(ctx, true);
}

function makeBoard(strokes = [], markers = []) {
  const undo = [];
  for (const [layer, entries] of Object.entries({ strokes, markers }))
    entries.forEach((after, index) =>
      undo.push({ layer, index, before: null, after }),
    );
  return { strokes, markers, undo, redo: [] };
}

// Crop the radar's transparent padding just as the replay viewer does.
function rebuild() {
  background.fillStyle = '#10171e';
  background.fillRect(0, 0, base.width, base.height);
  background.strokeStyle = '#1a242e';
  background.lineWidth = 1;
  background.lineCap = 'butt';
  background.beginPath();
  for (let i = 32; i < 1024; i += 64) {
    background.moveTo(i, 0);
    background.lineTo(i, 1024);
    background.moveTo(0, i);
    background.lineTo(1024, i);
  }
  background.stroke();
  if (image) {
    const { picture, bounds } = image;
    const scale = 964 / Math.max(bounds.w, bounds.h);
    const w = bounds.w * scale,
      h = bounds.h * scale;
    background.drawImage(
      picture,
      bounds.x * picture.width,
      bounds.y * picture.height,
      bounds.w * picture.width,
      bounds.h * picture.height,
      (1024 - w) / 2,
      (1024 - h) / 2,
      w,
      h,
    );
    for (const stroke of board.strokes) paintStroke(background, stroke, pathIcons);
  }
  paint();
  controls();
}

function png() {
  const snapshot = document.createElement('canvas');
  snapshot.width = snapshot.height = base.width;
  renderBoard(snapshot.getContext('2d'), false);
  return new Promise((resolve, reject) =>
    snapshot.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(Error('Could not export this drawing.')),
      'image/png',
    ),
  );
}

async function openBoard() {
  const current = ++generation;
  const map = activeMap;
  const hasFloors = Boolean(catalog[map].verticalsections?.lower);
  if (!hasFloors) $('floor').value = 'upper';
  const floor = $('floor').value;
  const key = map + ':' + floor;
  board = boards.get(key) ?? makeBoard();
  boards.set(key, board);
  draft = pointer = moving = image = null;
  selected = -1;
  $('manual-copy').hidden = true;
  $('floor-field').hidden = !hasFloors;
  const floorName = hasFloors
    ? floor === 'upper'
      ? 'Upper floor'
      : 'Lower floor'
    : '';
  $('board-floor').textContent = floorName;
  $('board-name').textContent = prettyMap(map);
  status('Loading map…');
  rebuild();
  try {
    const picture = new Image();
    picture.src =
      '../../assets/game/radars/' +
      map +
      (floor === 'lower' ? '_lower' : '') +
      '.png';
    await picture.decode();
    if (current !== generation) return;
    image = {
      picture,
      bounds: imageBounds(picture) ?? { x: 0, y: 0, w: 1, h: 1 },
    };
    rebuild();
    if (shared) {
      $('shared-image').src = canvas.toDataURL('image/png');
      $('shared-image').alt = [prettyMap(map), floorName, 'map drawing']
        .filter(Boolean)
        .join(' · ');
      $('shared-image').hidden = false;
    }
    status('');
  } catch {
    if (current !== generation) return;
    image = null;
    controls();
    status('Could not load this map. Reload the page to try again.');
  }
}

function position(e) {
  const box = canvas.getBoundingClientRect();
  const coord = (n) => Math.max(0, Math.min(1023, Math.round(n * 1023)));
  return [
    coord((e.clientX - box.left) / box.width),
    coord((e.clientY - box.top) / box.height),
  ];
}

function move(e, final) {
  const point = position(e);
  const last = draft.points.at(-1);
  const distance = Math.hypot(point[0] - last[0], point[1] - last[1]);
  if (distance === 0 || (!final && distance < 3)) return;
  if (draft.tool !== 'pen') {
    draft.points[1] = point;
    return;
  }
  // Consecutive samples along the same straight line need only its endpoints in a link.
  const previous = draft.points.at(-2);
  if (previous) {
    const dx = last[0] - previous[0],
      dy = last[1] - previous[1];
    const nx = point[0] - last[0],
      ny = point[1] - last[1];
    if (dx * ny === dy * nx && dx * nx + dy * ny > 0) draft.points.pop();
  }
  draft.points.push(point);
}

function apply(change, forward) {
  const entries = board[change.layer];
  const [before, after] = forward
    ? [change.before, change.after]
    : [change.after, change.before];
  entries.splice(change.index, before ? 1 : 0, ...(after ? [after] : []));
  $('manual-copy').hidden = true;
  status('');
  if (change.layer === 'strokes') rebuild();
  else {
    paint();
    controls();
  }
}

function commit(layer, index, after) {
  const change = { layer, index, before: board[layer][index] ?? null, after };
  board.undo.push(change);
  board.redo.length = 0;
  apply(change, true);
}

function hitMarker(x, y) {
  const radius = Math.max(
    markerRadius,
    (14 * canvas.width) / canvas.getBoundingClientRect().width,
  );
  return board.markers.findLastIndex(
    (m) => Math.hypot(x - m.x, y - m.y) <= radius,
  );
}

function markerPoint(x, y) {
  const clamp = (n) => Math.max(markerRadius, Math.min(1023 - markerRadius, n));
  return [clamp(x), clamp(y)];
}

function updateDrag(e) {
  const box = canvas.getBoundingClientRect();
  if (
    moving.palette &&
    (e.clientX < box.left ||
      e.clientX > box.right ||
      e.clientY < box.top ||
      e.clientY > box.bottom)
  ) {
    moving.point = null;
  } else {
    const [x, y] = position(e);
    moving.point = markerPoint(x - moving.dx, y - moving.dy);
  }
  paint();
}

function beginMarker(e, kind, index, palette) {
  e.currentTarget.setPointerCapture(e.pointerId);
  pointer = e.pointerId;
  const [x, y] = position(e);
  const m = board.markers[index];
  moving = {
    kind,
    index,
    palette,
    dx: m ? x - m.x : 0,
    dy: m ? y - m.y : 0,
    point: null,
  };
  updateDrag(e);
}

function finish(e) {
  if (pointer !== e.pointerId) return;
  pointer = null;
  if (moving) {
    updateDrag(e);
    const { kind, index, point } = moving;
    moving = null;
    if (point) {
      const [x, y] = point;
      selected = index < 0 ? board.markers.length : index;
      const previous = board.markers[selected];
      if (!previous || x !== previous.x || y !== previous.y) {
        commit('markers', selected, { kind, x, y });
        return;
      }
    }
    paint();
  } else if (draft) {
    move(e, true);
    const stroke = draft;
    draft = null;
    if (Object.hasOwn(grenadePaths, stroke.tool)) {
      const [start, end] = stroke.points;
      if (!end || (start[0] === end[0] && start[1] === end[1])) {
        paint();
        return;
      }
    }
    commit('strokes', board.strokes.length, stroke);
  }
}

function cancel(e) {
  if (e.pointerId !== pointer) return;
  draft = moving = pointer = null;
  paint();
}

async function loadMarkers() {
  await Promise.all(
    markerKinds.map(async (kind) => {
      const icon = new Image();
      icon.src = markerUrl(kind);
      await icon.decode();
      icons.set(kind, icon);
    }),
  );
  for (const [kind, { label, color }] of Object.entries(grenadePaths)) {
    const stamp = makePathIcon(icons.get(kind), color);
    pathIcons.set(kind, stamp);
    if (shared) continue;
    const choice = document.createElement('label');
    choice.style.setProperty('--path-color', color);
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'tool';
    radio.value = kind;
    radio.className = 'visually-hidden';
    const face = document.createElement('span');
    stamp.setAttribute('aria-hidden', 'true');
    face.append(stamp, label);
    choice.append(radio, face);
    $('path-tools').append(choice);
  }
  if (shared) return;
  for (const kind of markerKinds) {
    const name = markerName(kind);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.kind = kind;
    button.title = name;
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-pressed', 'false');
    const icon = icons.get(kind);
    icon.alt = '';
    icon.draggable = false;
    button.append(icon);
    button.onclick = () => arm(kind);
    button.onpointerdown = (e) => {
      if (!image || pointer !== null || !e.isPrimary || e.button !== 0) return;
      arm(kind);
      beginMarker(e, kind, -1, true);
    };
    button.onpointermove = (e) => {
      if (moving && e.pointerId === pointer) updateDrag(e);
    };
    button.onpointerup = finish;
    button.onlostpointercapture = cancel;
    $('marker-palette').append(button);
  }
}

canvas.onpointerdown = (e) => {
  if (shared || !image || pointer !== null || !e.isPrimary || e.button !== 0)
    return;
  const [x, y] = position(e);
  const tool = document.querySelector('[name=tool]:checked')?.value;
  const isGrenadePath = Object.hasOwn(grenadePaths, tool);
  const index = isGrenadePath ? -1 : hitMarker(x, y);
  if (index >= 0 || armed) {
    beginMarker(e, board.markers[index]?.kind ?? armed, index, false);
    return;
  }
  selected = -1;
  canvas.setPointerCapture(e.pointerId);
  pointer = e.pointerId;
  draft = {
    tool,
    width: Number($('width').value),
    points: [[x, y]],
  };
  if (!isGrenadePath) draft.color = ink;
  $('manual-copy').hidden = true;
  status('');
  paint();
};
canvas.onpointermove = (e) => {
  if (e.pointerId !== pointer) return;
  if (moving) updateDrag(e);
  else if (draft) {
    move(e, false);
    paint();
  }
};
canvas.onpointerup = finish;
canvas.onlostpointercapture = cancel;
canvas.onkeydown = (e) => {
  if (shared || !image || pointer !== null) return;
  if (e.key === 'Enter' && armed) {
    e.preventDefault();
    selected = board.markers.length;
    commit('markers', selected, { kind: armed, x: 512, y: 512 });
    return;
  }
  const marker = board.markers[selected];
  if (!marker) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    commit('markers', selected, null);
    selected = -1;
    return;
  }
  const delta = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }[e.key];
  if (delta) {
    e.preventDefault();
    const step = e.shiftKey ? 16 : 4;
    const [x, y] = markerPoint(
      marker.x + delta[0] * step,
      marker.y + delta[1] * step,
    );
    if (x !== marker.x || y !== marker.y)
      commit('markers', selected, { ...marker, x, y });
  }
};

function travel(forward) {
  if (!image || pointer !== null) return;
  const from = forward ? board.redo : board.undo;
  const to = forward ? board.undo : board.redo;
  if (!from.length) return;
  const change = from.pop();
  to.push(change);
  selected = -1;
  apply(change, forward);
}
$('undo').onclick = () => travel(false);
$('redo').onclick = () => travel(true);
$('map-options').onchange = (e) => {
  activeMap = e.target.value;
  $('floor').value = 'upper';
  openBoard();
};
$('floor').onchange = openBoard;

$('download').onclick = async () => {
  if (!image) return;
  try {
    const filename = [activeMap, $('floor').value, 'drawing.png'].join('-');
    const link = document.createElement('a');
    link.download = filename;
    link.href = URL.createObjectURL(await png());
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (error) {
    status(error.message);
  }
};
$('share').onclick = async () => {
  const link = new URL('./', location.href);
  link.searchParams.set('view', 'image');
  link.hash = encodeDrawing(
    activeMap,
    $('floor').value,
    board.strokes,
    board.markers,
  );
  $('link').value = link.href;
  try {
    await navigator.clipboard.writeText(link.href);
    status('Image link copied.');
  } catch {
    $('manual-copy').hidden = false;
    $('link').focus();
    $('link').select();
    status('Copy the selected image link.');
  }
};

async function init() {
  if (shared) {
    document.body.classList.add('shared-view');
    $('title').textContent = 'Shared map drawing';
    $('markers').hidden = true;
    $('drawing-maps').hidden =
      $('editor').hidden =
      $('intro').hidden =
      $('share').hidden =
      $('share-note').hidden =
      canvas.hidden =
        true;
    $('export-heading').textContent = 'Image';
  }
  try {
    const response = await fetch('../../assets/game/maps.json');
    if (!response.ok) throw Error('Could not load the map list.');
    [catalog] = await Promise.all([response.json(), loadMarkers()]);
    if (url.hash || shared) {
      const { map, floor, strokes, markers } = decodeDrawing(
        url.hash.slice(1),
        catalog,
      );
      activeMap = map;
      $('floor').value = floor;
      boards.set(map + ':' + floor, makeBoard(strokes, markers));
    }
    if (shared) {
      const edit = new URL(url);
      edit.searchParams.delete('view');
      $('edit').href = edit.href;
      $('edit').hidden = false;
    } else {
      renderMapPicker($('map-options'), toolMaps, activeMap);
    }
    await openBoard();
  } catch (error) {
    $('drawing-maps').hidden = $('editor').hidden = true;
    $('restart').hidden = false;
    status(error.message);
  }
}
window.addEventListener('hashchange', () => location.reload());
init();
