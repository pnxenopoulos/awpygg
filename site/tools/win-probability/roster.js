import { grenadeKinds, itemName, itemUrl } from '../../equipment.js';
import { attachTooltip } from '../../tooltip.js';
import {
  buyPresets,
  equipmentValue,
  presetLoadout,
  weaponChoices,
} from './loadout.js';

function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}
function button(cls, text) {
  const node = element('button', cls, text);
  node.type = 'button';
  return node;
}
function icon(item) {
  const img = element('img');
  img.src = '../../' + itemUrl(item);
  img.alt = '';
  return img;
}
function changed(control) {
  control.dispatchEvent(new Event('input', { bubbles: true }));
}

function weaponPicker() {
  const dialog = document.getElementById('weapon-picker');
  const title = dialog.querySelector('h2');
  const list = dialog.querySelector('.weapon-options');
  dialog.querySelector('.weapon-close').onclick = () => dialog.close();
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      dialog.close();
  };
  return (trigger, side, slot, label, select) => {
    title.textContent = label;
    list.replaceChildren();
    for (const item of [...weaponChoices(side, slot), '']) {
      const choice = button('weapon-option');
      if (item) choice.append(icon(item));
      choice.append(element('span', '', item ? itemName(item) : 'None'));
      choice.setAttribute('aria-pressed', String(trigger.value === item));
      choice.onclick = () => {
        dialog.close();
        if (trigger.value !== item) {
          select(item);
          changed(trigger);
        }
      };
      list.append(choice);
    }
    dialog.showModal();
  };
}

function makeRow(side, n, section, openWeapons, markCustom) {
  const name = (side === 3 ? 'CT ' : 'T ') + n;
  const row = element('div', 'loadout-row');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', name);
  const player = element('div', 'player-slot');
  const value = element('small');
  player.append(element('strong', '', name), value);
  row.append(player);

  function field(title, control, cls) {
    const box = element('div', 'roster-field ' + cls);
    box.append(element('span', 'field-title', title), control);
    row.append(box);
    return box;
  }
  function slider(title) {
    const input = element('input');
    input.type = 'range';
    input.name = title.toLowerCase();
    input.min = 0;
    input.max = 100;
    input.step = 1;
    input.value = 100;
    input.setAttribute('aria-label', name + ' ' + title);
    const box = field(title, input, 'slider-field');
    const current = element('span', 'slider-value');
    current.setAttribute('aria-hidden', 'true');
    box.insertBefore(current, input);
    return { input, current };
  }
  function checkbox(title) {
    const input = element('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', name + ' ' + title);
    const label = element('label', 'roster-field check-field');
    label.append(element('span', 'field-title', title), input);
    row.append(label);
    return input;
  }
  function weapon(slot) {
    const trigger = button('weapon-trigger');
    const title = slot === 'primary' ? 'Primary' : 'Secondary';
    const label = name + ' ' + title;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'weapon-picker');
    field(title, trigger, 'weapon-field ' + slot);
    function set(item) {
      trigger.value = item;
      const text = item ? itemName(item) : 'None';
      trigger.replaceChildren();
      if (item) trigger.append(icon(item));
      trigger.append(element('span', '', text));
      trigger.setAttribute('aria-label', label + ', ' + text);
    }
    trigger.onclick = () => openWeapons(trigger, side, slot, label, set);
    return { trigger, set };
  }

  const hp = slider('HP'),
    armor = slider('Armor');
  const helmet = checkbox('Helmet'),
    kit = side === 3 ? checkbox('Defuse kit') : null;
  const primary = weapon('primary'),
    secondary = weapon('secondary');
  const utility = element('div', 'grenade-buttons');
  utility.setAttribute('role', 'group');
  utility.setAttribute('aria-label', name + ' grenades');
  field('Grenades', utility, 'grenade-field');
  let counts = grenadeKinds.map(() => 0);
  const grenades = grenadeKinds.map((kind, i) => {
    const control = button('grenade-toggle');
    const badge = element('small');
    badge.setAttribute('aria-hidden', 'true');
    control.append(icon(kind), badge);
    utility.append(control);
    const title = itemName(kind);
    const cap = kind === 'flashbang' ? 2 : 1;
    const full = () => counts.reduce((sum, count) => sum + count, 0) >= 4;
    control.onclick = () => {
      if (!counts[i] && full()) return;
      counts[i] = counts[i] < cap && !full() ? counts[i] + 1 : 0;
      changed(control);
    };
    attachTooltip(control, () =>
      !counts[i] && full()
        ? 'Four grenades equipped. Remove one to add ' + title + '.'
        : title + ' · ' + counts[i] + ' of ' + cap,
    );
    return { control, badge, title };
  });
  section.append(row);
  row.oninput = (event) => {
    if (event.target !== hp.input) markCustom();
  };

  function set(gear) {
    if (gear.hp != null) hp.input.value = gear.hp;
    armor.input.value = gear.armor;
    helmet.checked = gear.helmet;
    if (kit) kit.checked = gear.kit;
    primary.set(gear.primary);
    secondary.set(gear.secondary);
    counts = gear.grenades;
  }
  function read() {
    const dead = hp.input.valueAsNumber === 0;
    hp.current.textContent = hp.input.value;
    armor.current.textContent = armor.input.value;
    row.classList.toggle('eliminated', dead);
    for (const el of [
      armor.input,
      helmet,
      kit,
      primary.trigger,
      secondary.trigger,
    ])
      if (el) el.disabled = dead;
    const total = counts.reduce((sum, count) => sum + count, 0);
    grenades.forEach(({ control, badge, title }, i) => {
      control.disabled = dead;
      control.setAttribute(
        'aria-disabled',
        String(dead || (!counts[i] && total >= 4)),
      );
      control.setAttribute('aria-pressed', String(counts[i] > 0));
      control.setAttribute(
        'aria-label',
        name + ' ' + title + ', ' + counts[i] + ' equipped',
      );
      badge.textContent = counts[i] || '';
    });
    const state = {
      side,
      hp: hp.input.valueAsNumber,
      armor: armor.input.valueAsNumber,
      helmet: helmet.checked,
      kit: kit?.checked ?? false,
      primary: primary.trigger.value,
      secondary: secondary.trigger.value,
      grenades: [...counts],
    };
    value.textContent = dead
      ? 'Dead'
      : '$' + equipmentValue(state).toLocaleString('en-US');
    return state;
  }
  return { set, read };
}

export function makeRoster(root) {
  const openWeapons = weaponPicker();
  const players = [];
  const restore = [];
  for (const [side, title] of [
    [3, 'Counter-Terrorists'],
    [2, 'Terrorists'],
  ]) {
    const section = element('section', 'tool-card team-inputs');
    const code = side === 3 ? 'CT' : 'T';
    section.dataset.side = code.toLowerCase();
    section.setAttribute('aria-label', title);
    const heading = element('h2');
    const emblem = element('img');
    emblem.src = '../../assets/game/teams/' + section.dataset.side + '.svg';
    emblem.alt = '';
    emblem.width = emblem.height = 26;
    heading.append(emblem, title);
    const header = element('div', 'team-heading');
    const preset = element('fieldset', 'segmented buy-preset');
    preset.append(element('legend', 'visually-hidden', code + ' buy preset'));
    const inputs = [];
    for (const buy of Object.keys(buyPresets)) {
      const label = element('label');
      const input = element('input');
      input.type = 'radio';
      input.name = code + '-buy';
      input.value = buy;
      input.checked = buy === 'Full buy';
      inputs.push(input);
      label.append(input, element('span', '', buy));
      preset.append(label);
    }
    const custom = element('small', 'custom-buy', 'Custom');
    custom.hidden = true;
    heading.append(custom);
    header.append(heading, preset);
    section.append(header);
    const labels = element('div', 'loadout-head');
    labels.setAttribute('aria-hidden', 'true');
    for (const t of [
      'Player',
      'HP',
      'Armor',
      'Helmet',
      ...(side === 3 ? ['Defuse kit'] : []),
      'Primary',
      'Secondary',
      'Grenades',
    ])
      labels.append(element('span', '', t));
    section.append(labels);
    const rows = Array.from({ length: 5 }, (_, i) =>
      makeRow(side, i + 1, section, openWeapons, () => {
        for (const input of inputs) input.checked = false;
        custom.hidden = false;
      }),
    );
    function apply(buy) {
      rows.forEach((row, i) => row.set(presetLoadout(buy, side, i + 1)));
      custom.hidden = true;
    }
    preset.oninput = (event) => apply(event.target.value);
    apply('Full buy');
    restore.push((team) => {
      rows.forEach((row, i) => row.set(team[i]));
      // HP is independent of the buy selection.
      for (const input of inputs) {
        input.checked = team.every((p, i) => {
          const gear = presetLoadout(input.value, side, i + 1);
          return Object.keys(gear).every((key) =>
            key === 'grenades'
              ? gear[key].every((n, j) => p[key][j] === n)
              : gear[key] === p[key],
          );
        });
      }
      custom.hidden = inputs.some((input) => input.checked);
    });
    players.push(...rows);
    root.append(section);
  }
  return {
    read: () => players.map((row) => row.read()),
    set: (states) =>
      restore.forEach((apply, i) => apply(states.slice(i * 5, i * 5 + 5))),
  };
}
