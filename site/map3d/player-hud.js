import { grenadeKinds, itemName, itemUrl, updateAmmo } from '../equipment.js';

export function inventoryItems(p, inventory = '') {
  // Older recordings have only the active item and some equipment slots.
  const items = new Map();
  for (const item of [p.primary, p.secondary, ...inventory.split(','), p.weapon]) {
    if (item) items.set(item, 1);
  }
  // Counts and carry flags update before a used item leaves the inventory.
  if (p.grenades) {
    for (const kind of grenadeKinds) items.delete(kind);
    p.grenades.forEach((count, i) => {
      if (count) items.set(grenadeKinds[i], count);
    });
  }
  items.delete('c4');
  if (p.flags & 1) items.set('c4', 1);
  if (p.flags & 2) items.set('defuser', 1);
  return Array.from(items, ([item, count]) => ({ item, count, active: item === p.weapon }));
}

function slot({ item, count, active }, primary) {
  const node = document.createElement('span');
  const icon = document.createElement('img');
  icon.src = itemUrl(item);
  icon.alt = item === 'defuser' ? 'Defuse kit' : itemName(item);
  node.title = icon.alt + (count > 1 ? ' ×' + count : '') + (active ? ' · Active' : '');
  if (active) node.setAttribute('aria-current', 'true');
  if (item === primary) node.className = 'primary';
  node.append(icon);
  if (count > 1) {
    const badge = document.createElement('b');
    badge.textContent = count;
    node.append(badge);
  }
  return node;
}

export class PlayerHud {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="scene-vitals">
        <span class="scene-hp" role="meter" aria-label="Health" aria-valuemin="0" aria-valuemax="100">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M5.5 1h5v4.5H15v5h-4.5V15h-5v-4.5H1v-5h4.5Z"/></svg>
          <b></b>
        </span>
        <span class="scene-armor" role="meter" aria-label="Armor" aria-valuemin="0" aria-valuemax="100">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0 15 3v4q0 5.5-7 9Q1 12.5 1 7V3Z"/></svg>
          <b></b>
        </span>
        <img alt="Helmet" title="Helmet equipped" src="${itemUrl('helmet')}" hidden />
        <div class="ammo" role="group" hidden></div>
      </div>
      <div class="scene-inventory" role="group" aria-label="Inventory"></div>`;
    this.hp = root.querySelector('.scene-hp');
    this.armor = root.querySelector('.scene-armor');
    this.helmet = root.querySelector('img');
    this.ammo = root.querySelector('.ammo');
    this.items = root.querySelector('.scene-inventory');
  }

  update(player, timeline) {
    if (!player) {
      if (!this.root.hidden) this.root.hidden = true;
      return;
    }
    if (this.root.hidden) this.root.hidden = false;
    if (player.ammo !== this.lastAmmo) {
      this.lastAmmo = player.ammo;
      updateAmmo(this.ammo, player.ammo);
    }
    const inventory = timeline?.frames?.inventoryAt(timeline.index, player.id);
    const key = [inventory, player.primary, player.secondary, player.weapon,
      player.grenades, player.flags & 3].join('|');
    if (key !== this.inventoryKey) {
      this.inventoryKey = key;
      const entries = inventoryItems(player, inventory);
      this.items.replaceChildren(...entries.map((entry) => slot(entry, player.primary)));
    }
    const vitals = [player.hp, player.armor, player.helmet].join('|');
    if (vitals === this.vitalsKey) return;
    this.vitalsKey = vitals;
    for (const [meter, value] of [[this.hp, player.hp], [this.armor, player.armor]]) {
      meter.setAttribute('aria-valuenow', value);
      meter.querySelector('b').textContent = value;
      meter.style.setProperty('--level', Math.min(100, value) + '%');
    }
    this.helmet.hidden = !player.helmet;
  }
}
