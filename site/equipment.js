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
  return (
    './assets/game/equipment/' +
    encodeURIComponent(item === 'knife_ghost' ? 'knife' : item) +
    '.svg'
  );
}

export function drawItemIcon(ctx, img, x, y, w, h) {
  const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const iw = img.naturalWidth * scale,
    ih = img.naturalHeight * scale;
  ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
