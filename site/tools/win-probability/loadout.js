import { grenadeKinds, itemName } from '../../equipment.js';

// Replacement prices from Valve's scripts/weapons.vdata (see scripts/ASSETS.md).
export const primaryPrices = {
  ak47: 2700,
  aug: 3300,
  awp: 4750,
  bizon: 1300,
  famas: 1950,
  g3sg1: 5000,
  galilar: 1800,
  m249: 5200,
  m4a1: 2900,
  m4a1_silencer: 2900,
  mac10: 1050,
  mag7: 1300,
  mp5sd: 1400,
  mp7: 1400,
  mp9: 1250,
  negev: 1700,
  nova: 1050,
  p90: 2350,
  sawedoff: 1100,
  scar20: 5000,
  sg556: 3000,
  ssg08: 1700,
  ump45: 1200,
  xm1014: 2000,
};
export const secondaryPrices = {
  cz75a: 500,
  deagle: 700,
  elite: 300,
  fiveseven: 500,
  glock: 200,
  hkp2000: 200,
  p250: 300,
  revolver: 600,
  tec9: 500,
  usp_silencer: 200,
};
// Counts of live player loadouts at freeze end in 372 rounds from 18 local demos.
// Ties and weapons outside this sample use display-name order.
const weaponFrequency = {
  3: {
    primary: {
      m4a1_silencer: 543,
      ak47: 271,
      m4a1: 262,
      awp: 234,
      mp9: 89,
      famas: 29,
      aug: 20,
      ssg08: 14,
      galilar: 4,
      mp7: 4,
      xm1014: 2,
      mac10: 1,
      mag7: 1,
    },
    secondary: {
      usp_silencer: 1435,
      fiveseven: 148,
      deagle: 93,
      elite: 57,
      tec9: 53,
      p250: 28,
      hkp2000: 28,
      glock: 11,
      cz75a: 6,
    },
  },
  2: {
    primary: {
      ak47: 934,
      galilar: 193,
      awp: 145,
      mac10: 78,
      m4a1_silencer: 26,
      m4a1: 13,
      ssg08: 5,
      mp5sd: 4,
      mp7: 3,
    },
    secondary: {
      glock: 1385,
      tec9: 209,
      deagle: 108,
      usp_silencer: 75,
      p250: 50,
      fiveseven: 18,
      elite: 11,
      revolver: 1,
    },
  },
};
export function weaponChoices(side, slot) {
  const counts = weaponFrequency[side][slot];
  const prices = slot === 'primary' ? primaryPrices : secondaryPrices;
  return Object.keys(prices).sort(
    (a, b) =>
      (counts[b] ?? 0) - (counts[a] ?? 0) ||
      itemName(a).localeCompare(itemName(b)),
  );
}

const gearPrices = {
  hegrenade: 300,
  flashbang: 200,
  smokegrenade: 300,
  molotov: 400,
  incendiary: 500,
  decoy: 50,
  kevlar: 650,
  assaultsuit: 1000,
  defuser: 400,
};

export const buyPresets = {
  Eco: { ct: '', t: '', armor: 0, helmet: false, grenades: [] },
  'Half buy': {
    ct: 'mp9',
    t: 'mac10',
    armor: 100,
    helmet: false,
    grenades: ['flashbang'],
  },
  'Full buy': {
    ct: 'm4a1',
    t: 'ak47',
    armor: 100,
    helmet: true,
    kits: 1,
    grenades: ['flashbang', 'smokegrenade'],
    fire: true,
  },
};

export function presetLoadout(buy, side, slot) {
  const preset = buyPresets[buy];
  const ct = side === 3;
  const utility = new Set(preset.grenades);
  if (preset.fire) utility.add(ct ? 'incendiary' : 'molotov');
  return {
    armor: preset.armor,
    helmet: preset.helmet,
    kit: ct && slot <= (preset.kits ?? 0),
    primary: ct ? preset.ct : preset.t,
    secondary: ct ? 'usp_silencer' : 'glock',
    grenades: grenadeKinds.map((kind) => Number(utility.has(kind))),
  };
}

export function equipmentValue(player) {
  if (player.hp === 0) return 0;
  const vest = player.armor > 0 ? gearPrices.kevlar : 0;
  const helmet = player.helmet ? gearPrices.assaultsuit - gearPrices.kevlar : 0;
  const kit = player.side === 3 && player.kit ? gearPrices.defuser : 0;
  const utility = player.grenades.reduce(
    (value, count, i) => value + count * gearPrices[grenadeKinds[i]],
    0,
  );
  return (
    vest +
    helmet +
    kit +
    utility +
    (primaryPrices[player.primary] ?? 0) +
    (secondaryPrices[player.secondary] ?? 0)
  );
}
