import {
  grenadeKinds,
  itemName,
  itemUrl,
  drawItemIcon,
} from '../../equipment.js';

// These indices and the 1024-square coordinate system are part of the v1 link format.
export const colors = [
  ['Gold', '#ffbb48'],
  ['Blue', '#79c3ff'],
  ['Green', '#76e3a4'],
  ['Red', '#ff797d'],
  ['White', '#f6f4e9'],
];
// New path tools append to this order so existing share links retain their meaning.
export const grenadePaths = {
  hegrenade: { label: 'HE', color: '#72db83' },
  smokegrenade: { label: 'Smoke', color: '#bdc4cd' },
  flashbang: { label: 'Flash', color: '#ffe16a' },
  molotov: { label: 'Fire', color: '#ff7373' },
  decoy: { label: 'Decoy', color: '#c696ff' },
};
export const tools = ['pen', 'arrow', 'circle', ...Object.keys(grenadePaths)];
export const widths = [3, 6, 11];
const alphabet =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Marker indices are stable in v2 links. Strokes retain their v1 encoding.
export const markerKinds = ['ct', 't', ...grenadeKinds];
export const markerRadius = 23;
export function markerName(kind) {
  return kind === 'ct' || kind === 't' ? kind.toUpperCase() : itemName(kind);
}
export function markerUrl(kind) {
  return kind === 'ct' || kind === 't'
    ? '../../assets/game/teams/' + kind + '.svg'
    : '../../' + itemUrl(kind);
}

function encodePoint(x, y) {
  return (
    alphabet[x >> 6] + alphabet[x & 63] + alphabet[y >> 6] + alphabet[y & 63]
  );
}

function decodePoint(text) {
  const digits = Array.from(text, (c) => alphabet.indexOf(c));
  if (
    digits.length !== 4 ||
    digits.some((n) => n < 0) ||
    digits[0] >= 16 ||
    digits[2] >= 16
  )
    throw Error('Invalid drawing coordinates.');
  return [digits[0] * 64 + digits[1], digits[2] * 64 + digits[3]];
}

export function paintMarker(ctx, icon, { kind, x, y }) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, markerRadius, 0, 2 * Math.PI);
  ctx.fillStyle = '#131820';
  ctx.fill();
  ctx.strokeStyle =
    kind === 'ct' ? '#8cbcf3' : kind === 't' ? '#f1bb69' : '#b5bdc9';
  ctx.lineWidth = 2;
  ctx.stroke();
  drawItemIcon(ctx, icon, x - 16, y - 16, 32, 32);
  ctx.restore();
}

export function encodeDrawing(map, floor, strokes, markers = []) {
  const paths = strokes.map(({ tool, color = 0, width, points }) => {
    let path =
      alphabet[tools.indexOf(tool)] + alphabet[color] + alphabet[width];
    for (const [x, y] of points) path += encodePoint(x, y);
    return path;
  });
  const hasGrenadePaths = strokes.some(({ tool }) =>
    Object.hasOwn(grenadePaths, tool),
  );
  if (!hasGrenadePaths && !markers.length)
    return ['v1', map, floor, paths.join('.')].join(':');
  const pins = markers.map(
    ({ kind, x, y }) => alphabet[markerKinds.indexOf(kind)] + encodePoint(x, y),
  );
  const version = hasGrenadePaths ? 'v3' : 'v2';
  return [version, map, floor, paths.join('.'), pins.join('')].join(':');
}

export function decodeDrawing(fragment, maps) {
  function invalid() {
    throw Error('This drawing link is incomplete or unsupported.');
  }
  const parts = fragment.split(':');
  const [version, map, floor, paths, pins = ''] = parts;
  if (
    !(
      (version === 'v1' && parts.length === 4) ||
      ((version === 'v2' || version === 'v3') && parts.length === 5)
    ) ||
    !Object.hasOwn(maps, map) ||
    !(
      floor === 'upper' ||
      (floor === 'lower' && maps[map].verticalsections?.lower)
    )
  )
    invalid();
  const strokes = paths
    ? paths.split('.').map((path) => {
        const [toolIndex, color, width] = Array.from(path.slice(0, 3), (c) =>
          alphabet.indexOf(c),
        );
        const tool = tools[toolIndex];
        if (
          !tool ||
          !colors[color] ||
          !widths[width] ||
          path.length < 7 ||
          (path.length - 3) % 4
        )
          invalid();
        const points = [];
        for (let i = 3; i < path.length; i += 4) {
          points.push(decodePoint(path.slice(i, i + 4)));
        }
        if (Object.hasOwn(grenadePaths, tool)) {
          if (version !== 'v3' || color !== 0 || points.length !== 2) invalid();
          return { tool, width, points };
        }
        if (tool !== 'pen' && points.length > 2) invalid();
        return { tool, color, width, points };
      })
    : [];
  if (pins.length % 5) invalid();
  const markers = [];
  for (let i = 0; i < pins.length; i += 5) {
    const kind = markerKinds[alphabet.indexOf(pins[i])];
    if (!kind) invalid();
    const [x, y] = decodePoint(pins.slice(i + 1, i + 5));
    markers.push({ kind, x, y });
  }
  return { map, floor, strokes, markers };
}

export function makePathIcon(icon, color) {
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 64;
  const ctx = stamp.getContext('2d');
  drawItemIcon(ctx, icon, 0, 0, stamp.width, stamp.height);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, stamp.width, stamp.height);
  return stamp;
}

function paintGrenadePath(ctx, points, weight, color, icon) {
  const [endX, endY] = points.at(-1);
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  ctx.lineTo(endX, endY);
  ctx.lineCap = 'round';
  ctx.lineWidth = weight + 3;
  ctx.strokeStyle = '#131820';
  ctx.stroke();
  ctx.lineWidth = weight;
  ctx.strokeStyle = color;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(endX, endY, markerRadius, 0, 2 * Math.PI);
  ctx.fillStyle = '#131820';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.drawImage(icon, endX - 16, endY - 16, 32, 32);
}

export function paintStroke(ctx, { tool, color, width, points }, pathIcons) {
  if (Object.hasOwn(grenadePaths, tool)) {
    paintGrenadePath(
      ctx, points, widths[width], grenadePaths[tool].color, pathIcons.get(tool),
    );
    return;
  }
  const [x, y] = points[0];
  const [endX, endY] = points.at(-1);
  const weight = widths[width];
  ctx.lineWidth = weight;
  ctx.strokeStyle = ctx.fillStyle = colors[color][1];
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (points.length === 1 || (tool !== 'pen' && x === endX && y === endY)) {
    ctx.arc(x, y, weight / 2, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  if (tool === 'circle') {
    ctx.arc(x, y, Math.hypot(endX - x, endY - y), 0, 2 * Math.PI);
  } else {
    ctx.moveTo(x, y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    if (tool === 'arrow') {
      const a = Math.atan2(endY - y, endX - x);
      const head = Math.min(weight * 4, Math.hypot(endX - x, endY - y) * 0.6);
      for (const angle of [a - 0.5, a + 0.5]) {
        ctx.moveTo(endX, endY);
        ctx.lineTo(
          endX - head * Math.cos(angle),
          endY - head * Math.sin(angle),
        );
      }
    }
  }
  ctx.stroke();
}
