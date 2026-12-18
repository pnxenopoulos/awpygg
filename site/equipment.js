// Order of the inventory count columns in the packed player row.
export const grenadeKinds = [
  'hegrenade',
  'flashbang',
  'smokegrenade',
  'molotov',
  'incendiary',
  'decoy',
];
const names = {
  hegrenade: 'HE grenade',
  flashbang: 'Flashbang',
  smokegrenade: 'Smoke grenade',
  molotov: 'Molotov',
  incendiary: 'Incendiary grenade',
  decoy: 'Decoy grenade',
  c4: 'C4',
  ak47: 'AK-47',
  m4a1: 'M4A4',
  m4a1_silencer: 'M4A1-S',
  usp_silencer: 'USP-S',
  hkp2000: 'P2000',
  awp: 'AWP',
  sg556: 'SG 553',
  ssg08: 'SSG 08',
  galilar: 'Galil AR',
  deagle: 'Desert Eagle',
  cz75a: 'CZ75-Auto',
  elite: 'Dual Berettas',
  fiveseven: 'Five-SeveN',
  glock: 'Glock-18',
  revolver: 'R8 Revolver',
  tec9: 'Tec-9',
  m249: 'M249',
  g3sg1: 'G3SG1',
  scar20: 'SCAR-20',
  bizon: 'PP-Bizon',
  mac10: 'MAC-10',
  mag7: 'MAG-7',
  mp5sd: 'MP5-SD',
  sawedoff: 'Sawed-Off',
  ump45: 'UMP-45',
  nova: 'Nova',
  negev: 'Negev',
};
export function itemName(item) {
  if (!item) return 'Unarmed';
  if (names[item]) return names[item];
  if (item.startsWith('knife_'))
    return (
      item
        .slice(6)
        .replaceAll('_', ' ')
        .replace(/\b\w/g, (letter) => letter.toUpperCase()) + ' Knife'
    );
  return item.replaceAll('_', ' ').toUpperCase();
}
export function itemUrl(item) {
  if (item === 'hkp2000') item = 'p2000';
  return (
    './assets/game/equipment/' +
    encodeURIComponent(item === 'knife_ghost' ? 'knife' : item) +
    '.svg'
  );
}

// The reserve is the demo's own counter, which can be measured in magazines.
export function updateAmmo(node, ammo) {
  node.hidden = !ammo;
  if (!ammo) return;
  const { magazine, reserve } = ammo;
  node.title = magazine + ' in magazine · ' + reserve + ' in reserve';
  node.setAttribute('aria-label', node.title);
  const loaded = document.createElement('b');
  loaded.textContent = magazine;
  node.replaceChildren(loaded, ' / ' + reserve);
}

export function drawItemIcon(ctx, img, x, y, w, h) {
  const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const iw = img.naturalWidth * scale,
    ih = img.naturalHeight * scale;
  ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
