import { attachTooltip } from './tooltip.js';

export const wpaField = [
  'wpa',
  'WPA',
  'Win Probability Added. Sum the player’s signed kill, damage, flash assist, bomb plant, and trade contributions across the selected rounds. A 10 percentage-point gain is +0.10 WPA.',
];
const columns = [
  ['name', 'Player'],
  ['kills', 'Kills'],
  ['deaths', 'Deaths'],
  ['assists', 'Assists'],
  [
    'trades',
    'Trades',
    'Trade kills. Count a kill when the player eliminates an opponent who killed a teammate within the previous 5.25 seconds.',
  ],
  [
    'kast',
    'KAST%',
    'Kill, Assist, Survive, or Traded. Divide rounds with at least one of these outcomes by rounds played and multiply by 100. Each round counts once.',
  ],
  [
    'adr',
    'ADR',
    'Average damage per round. Divide total health damage dealt to enemies by rounds played. Damage is capped at the health the enemy had left.',
  ],
  wpaField,
  ['first_kills', 'First kills'],
  ['first_deaths', 'First deaths'],
  ['flash_assists', 'Flash assists'],
];
const multikills = [
  ['multi', 'Total', 'Rounds with two or more kills'],
  ['k2', '2K', 'Two-kill rounds'],
  ['k3', '3K', 'Three-kill rounds'],
  ['k4', '4K', 'Four-kill rounds'],
  ['k5', '5K+', 'Rounds with five or more kills'],
];
const probability = [
  columns[0],
  ['wpa', 'Total WPA', wpaField[2]],
  [
    'kill_wpa',
    'Kills',
    'Net WPA on non-trade kills and deaths, after flash assists receive their share.',
  ],
  [
    'damage_wpa',
    'Damage',
    'Net WPA from enemy damage dealt or taken on nonlethal hits. Lethal hits count under kills or trades.',
  ],
  [
    'flash_wpa',
    'Flash assists',
    'Flash assisters split 25% of the attacking pair’s gain on a kill.',
  ],
  [
    'plant_wpa',
    'Bomb plants',
    'Player WPA from completed plants. Eligible teammates split half of the plant share by support weight. A plant on the same tick as combat gives both shares to the teams.',
  ],
  [
    'trade_wpa',
    'Trades',
    'Net WPA from trade kills, deaths on those kills, and credit recovered by a traded teammate. Recovery is half the smaller of the original loss and the available trade gain after flash assists.',
  ],
];
const wpaFormat = new Intl.NumberFormat('en-US', {
  signDisplay: 'exceptZero',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatPlayerStat(key, value) {
  if (value == null) return '—';
  if (key === 'wpa' || key.endsWith('_wpa'))
    return wpaFormat.format(Math.abs(value) < 0.005 ? 0 : value);
  if (key === 'kast') return value.toFixed(1) + '%';
  if (key === 'adr') return value.toFixed(1);
  return String(value);
}

export class StatsTable {
  constructor(table, filters, views) {
    this.table = table;
    this.filters = filters;
    this.views = views;
    this.headers = new Map();
    this.configure();
    filters.addEventListener('change', () => this.render());
    views.addEventListener('change', () => {
      this.configure();
      this.render();
    });
  }

  configure() {
    this.breakdown =
      this.views.querySelector('input:checked').value === 'probability';
    this.fields = this.breakdown ? probability : [...columns, ...multikills];
    this.sortKey = this.breakdown ? 'wpa' : 'kills';
    this.descending = true;
    this.headers.clear();
    this.table.deleteTHead();
    this.table.setAttribute(
      'aria-label',
      this.breakdown
        ? 'Win Probability Added by player and component'
        : 'Player statistics by team',
    );
    const head = this.table.createTHead();
    const top = head.insertRow();
    if (this.breakdown) {
      for (const col of probability) this.header(top, col);
      return;
    }
    const sub = head.insertRow();
    for (const col of columns) this.header(top, col).rowSpan = 2;
    const group = document.createElement('th');
    group.colSpan = multikills.length;
    group.scope = 'colgroup';
    group.className = 'multi-heading';
    group.textContent = 'Multikill rounds';
    top.append(group);
    for (const col of multikills) this.header(sub, col);
  }

  header(row, [key, label, detail]) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sort-stat';
    button.textContent = label;
    const explain =
      ['trades', 'kast', 'adr', 'wpa'].includes(key) || key.endsWith('_wpa');
    button.title = explain ? 'Sort by ' + label : detail || label;
    button.setAttribute(
      'aria-label',
      'Sort by ' + (explain ? label : detail || label),
    );
    button.onclick = () => {
      this.descending =
        this.sortKey === key ? !this.descending : key !== 'name';
      this.sortKey = key;
      this.render();
    };
    if (explain) {
      const controls = document.createElement('span');
      controls.className = 'stat-header';
      const info = document.createElement('button');
      info.type = 'button';
      info.className = 'stat-info';
      info.textContent = 'ⓘ';
      info.setAttribute('aria-label', 'About ' + label);
      attachTooltip(info, detail);
      controls.append(button, info);
      cell.append(controls);
    } else cell.append(button);
    row.append(cell);
    this.headers.set(key, cell);
    return cell;
  }

  setMatch(names, teams) {
    this.names = names;
    this.teams = teams;
    this.filters.querySelector('[value="match"]').checked = true;
    this.views.querySelector('[value="standard"]').checked = true;
    this.configure();
    this.render();
  }

  render() {
    const scope = this.filters.querySelector('input:checked').value;
    for (const [key, cell] of this.headers) {
      if (key === this.sortKey)
        cell.setAttribute(
          'aria-sort',
          this.descending ? 'descending' : 'ascending',
        );
      else cell.removeAttribute('aria-sort');
    }
    for (const body of [...this.table.tBodies]) body.remove();
    const compare = (a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (this.sortKey === 'name') return this.descending ? -byName : byName;
      const left = a[scope]?.[this.sortKey],
        right = b[scope]?.[this.sortKey];
      if (left == null || right == null)
        return Number(left == null) - Number(right == null) || byName;
      return (this.descending ? right - left : left - right) || byName;
    };
    for (const [index, team] of this.teams.entries()) {
      const body = this.table.createTBody();
      const heading = document.createElement('th');
      heading.scope = 'rowgroup';
      heading.colSpan = this.fields.length;
      heading.className = 'stats-team';
      const name = document.createElement('span');
      name.textContent = this.names[index];
      heading.append(name);
      body.insertRow().append(heading);
      for (const player of [...team].sort(compare)) {
        const row = body.insertRow();
        const name = document.createElement('th');
        name.scope = 'row';
        name.textContent = player.name;
        if (!player.id.startsWith('bot/')) name.title = 'Steam ID ' + player.id;
        row.append(name);
        const stats = player[scope];
        for (const [key] of this.fields.slice(1)) {
          const cell = row.insertCell();
          cell.textContent = formatPlayerStat(key, stats?.[key]);
        }
      }
    }
  }
}
