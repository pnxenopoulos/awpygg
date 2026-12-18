import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { itemUrl } from '../site/equipment.js';
import {
  decodeDrawing,
  encodeDrawing,
  grenadePaths,
  markerKinds,
} from '../site/tools/map-drawing/drawing.js';
import {
  equipmentValue,
  presetLoadout,
  weaponChoices,
} from '../site/tools/win-probability/loadout.js';
import {
  decodeScenario,
  encodeScenario,
} from '../site/tools/win-probability/share.js';
import { estimateScenario } from '../site/tools/win-probability/scenario.js';

const json = async (path) =>
  JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const maps = await json('../site/assets/game/maps.json');
const strokes = [
  {
    tool: 'pen',
    color: 1,
    width: 2,
    points: [
      [0, 0],
      [64, 128],
      [1023, 1023],
    ],
  },
  {
    tool: 'circle',
    color: 2,
    width: 0,
    points: [
      [453, 394],
      [622, 388],
    ],
  },
  {
    tool: 'arrow',
    color: 0,
    width: 1,
    points: [
      [322, 330],
      [700, 120],
    ],
  },
];
for (const [map, floor, marks] of [
  ['de_nuke', 'lower', strokes],
  ['de_mirage', 'upper', []],
]) {
  assert.deepEqual(decodeDrawing(encodeDrawing(map, floor, marks), maps), {
    map,
    floor,
    strokes: marks,
    markers: [],
  });
}
const markers = markerKinds.map((kind, i) => ({
  kind,
  x: 1023 - 36 * i,
  y: i * 64,
}));
const annotated = encodeDrawing('de_nuke', 'lower', strokes, markers);
assert.deepEqual(decodeDrawing(annotated, maps), {
  map: 'de_nuke',
  floor: 'lower',
  strokes,
  markers,
});
const throws = Object.keys(grenadePaths).map((tool, i) => ({
  tool,
  width: i % 3,
  points: [
    [0, i],
    [1023, 1023 - i],
  ],
}));
for (const pins of [markers, []]) {
  const layers = [strokes[0], ...throws, strokes[1]];
  const link = encodeDrawing('de_train', 'lower', layers, pins);
  assert.ok(link.startsWith('v3:'));
  assert.deepEqual(decodeDrawing(link, maps), {
    map: 'de_train',
    floor: 'lower',
    strokes: layers,
    markers: pins,
  });
}
const singleThrow = encodeDrawing('de_mirage', 'upper', [throws[0]]);
for (const broken of [
  singleThrow.replace('v3:', 'v2:'),
  singleThrow.slice(0, -5) + ':',
  singleThrow.slice(0, -1) + 'AAAA:',
  'v2:de_mirage:upper:',
  'v2:de_nuke:upper::ZAAAA',
  'v2:de_nuke:upper::AAB',
  'v1:de_mirage:lower:',
  'v1:unknown:upper:',
  'v1:de_nuke:upper:AAAZAAA',
  'v1:de_nuke:upper:AAA',
  'v1:de_nuke:lower:!AAABAA',
]) {
  assert.throws(() => decodeDrawing(broken, maps));
}

// Both sides can select pickups. Each slot opens with the most observed weapon on that side.
const site = new URL('../site/', import.meta.url);
for (const [slot, ctFirst, tFirst] of [
  ['primary', 'm4a1_silencer', 'ak47'],
  ['secondary', 'usp_silencer', 'glock'],
]) {
  const ct = weaponChoices(3, slot);
  const t = weaponChoices(2, slot);
  assert.equal(ct[0], ctFirst);
  assert.equal(t[0], tFirst);
  assert.deepEqual(new Set(ct), new Set(t));
  await Promise.all(
    ct.map(async (item) => {
      assert.match(
        await readFile(new URL(itemUrl(item), site), 'utf8'),
        /<svg/,
      );
    }),
  );
}

const model = await json('../site/assets/models/glm-round-win-v1.json');
const players = Array.from({ length: 10 }, (_, i) => ({
  side: i < 5 ? 3 : 2,
  hp: 100,
  armor: 100,
  helmet: true,
  kit: i === 0,
  primary: i < 5 ? 'm4a1' : 'ak47',
  secondary: i < 5 ? 'usp_silencer' : 'glock',
  grenades: [0, 0, 0, 0, 0, 0],
}));
const live = {
  map: 'de_mirage',
  phase: 'live',
  seconds: 90,
  players,
  defuser: null,
};
// Independent predict_glm estimates on Mirage with 90 seconds left (CT rows, T columns).
const tiers = ['Eco', 'Half buy', 'Full buy'];
const ctChance = [
  [0.5157345018708284, 0.08334602590183621, 0.07414248442564454],
  [0.8540954538637294, 0.33323325280242916, 0.3056362913193929],
  [0.9494206861556691, 0.6157674473240504, 0.5853120656596216],
];
for (const [ct, ctBuy] of tiers.entries()) {
  for (const [t, tBuy] of tiers.entries()) {
    const roster = players.map(({ hp, side }, i) => ({
      hp,
      side,
      ...presetLoadout(side === 3 ? ctBuy : tBuy, side, (i % 5) + 1),
    }));
    assert.ok(
      Math.abs(
        estimateScenario(model, { ...live, players: roster }).ct -
          ctChance[ct][t],
      ) < 1e-12,
      ctBuy + ' vs ' + tBuy,
    );
  }
}
const mixed = structuredClone(players);
Object.assign(mixed[0], {
  hp: 23,
  armor: 48,
  helmet: false,
  primary: 'awp',
  secondary: 'deagle',
  grenades: [0, 2, 1, 0, 0, 0],
});
Object.assign(mixed[1], {
  hp: 77,
  armor: 0,
  helmet: false,
  primary: 'mp9',
  secondary: 'p250',
  grenades: [1, 0, 0, 0, 1, 0],
});
mixed[2].grenades[5] = 1;
Object.assign(mixed[5], {
  hp: 58,
  primary: '',
  secondary: 'deagle',
  grenades: [0, 0, 0, 1, 0, 0],
});
mixed[6].grenades[0] = 1;
for (const i of [3, 4, 7, 8, 9]) mixed[i].hp = 0;
assert.deepEqual(
  mixed.map(equipmentValue),
  [7200, 2350, 4150, 0, 0, 2100, 4200, 0, 0, 0],
);
const retake = {
  map: 'de_nuke',
  phase: 'planted',
  seconds: 8,
  site: 'B',
  players: mixed,
  defuser: 0,
  defuseLeft: 4,
};
// Upstream predict_glm for a rifle-only round and a mixed retake.
assert.ok(
  Math.abs(estimateScenario(model, live).ct - 0.49036692442162266) < 1e-12,
);
assert.ok(
  Math.abs(estimateScenario(model, retake).ct - 0.347017105409719) < 1e-12,
);
// Starting a contested defuse has no progress yet. An infeasible attempt
// earns no progress even after the defender has spent time on it.
for (const attempt of [
  { ...retake, defuseLeft: 5 },
  { ...retake, seconds: 3 },
]) {
  assert.equal(
    estimateScenario(model, attempt).ct,
    estimateScenario(model, { ...attempt, defuser: null }).ct,
  );
}
const noTs = mixed.map((p) => (p.side === 2 ? { ...p, hp: 0 } : p));
assert.equal(
  estimateScenario(model, { ...retake, players: noTs }).ct,
  478 / 480,
);
assert.equal(estimateScenario(model, { ...live, players: noTs }).ct, 1);
assert.equal(
  estimateScenario(model, {
    ...retake,
    players: mixed.map((p) => (p.side === 3 ? { ...p, hp: 0 } : p)),
  }).ct,
  0,
);
const supported = ['de_mirage', 'de_nuke'];
const clocks = { live: 90, planted: 8 };
for (const setup of [live, retake]) {
  const { seconds, ...saved } = {
    site: 'A',
    defuseLeft: null,
    ...setup,
    clocks,
  };
  assert.equal(clocks[setup.phase], seconds);
  const fragment = encodeScenario(saved);
  assert.match(fragment, /^v1\.[\w-]+$/);
  assert.ok(fragment.length < 1024);
  const decoded = decodeScenario(fragment, supported);
  assert.deepEqual(decoded, saved);
  assert.deepEqual(
    estimateScenario(model, {
      ...decoded,
      seconds: decoded.clocks[decoded.phase],
    }),
    estimateScenario(model, setup),
  );
}
const shared = { ...retake, clocks };
for (const changes of [
  { map: 'de_train' },
  { phase: 'live' },
  { players: mixed.slice(1) },
  { clocks: { ...clocks, planted: 41 } },
  { site: 'C' },
  { defuser: 3 },
  { defuser: 5 },
  { defuseLeft: 5.1 },
  { defuseLeft: 0 },
]) {
  assert.throws(() =>
    decodeScenario(encodeScenario({ ...shared, ...changes }), supported),
  );
}
for (const invalid of [
  { hp: 101 },
  { armor: -1 },
  { primary: 'constructor' },
  { secondary: 'ak47' },
  { grenades: [2, 0, 0, 0, 0, 0] },
  { grenades: [1, 2, 1, 0, 0, 1] },
]) {
  const broken = structuredClone(shared);
  Object.assign(broken.players[0], invalid);
  assert.throws(() => decodeScenario(encodeScenario(broken), supported));
}
for (const fragment of ['v2.unknown', 'v1.abc', 'v1.' + 'a'.repeat(2048)])
  assert.throws(() => decodeScenario(fragment, supported));

console.log(
  'Verified shared grenade paths and map markers, player loadouts, GLM estimates and scenario links.',
);
