import { downloadCsv, playerRows } from './export.js';
import { attachTooltip } from './tooltip.js';

export const wpaField = [
  'wpa',
  'WPA',
  'Win Probability Added. The viewer uses GLM round-win v1 to measure the change credited to each player. The total sums their signed damage, trade, flash assist, bomb, and clock contributions across the selected rounds. A 10 percentage-point gain is +0.10 WPA.',
];
export const headshotFields = [
  ['headshot_kills', 'Headshots'],
  [
    'headshot_pct',
    'HS%',
    'Percentage of enemy kills that were headshots. Players with no kills show 0%.',
  ],
];
const columns = [
  ['name', 'Player'],
  ['kills', 'Kills'],
  ...headshotFields,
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
    'damage_wpa',
    'Damage',
    'Net WPA from enemy damage dealt and taken, including non-trade kills. A deciding enemy kill uses the observed win.',
  ],
  [
    'trade_wpa',
    'Trades',
    'Net WPA from trade kills, their victims and traded teammates. After flash assists, the traded teammate recovers half the smaller of their original loss and the remaining trade gain.',
  ],
  [
    'flash_wpa',
    'Flash assists',
    'Flash assisters split 25% of the attacking pair’s gain on a kill.',
  ],
  [
    'bomb_wpa',
    'Bomb',
    'Net WPA from plants, defuses and explosions. CTs split plant defense. The planter shares with eligible helpers. Defuses use both full rosters, and explosions use survivors just before the blast.',
  ],
  [
    'clock_wpa',
    'Clock',
    'When time expires before a plant, compare the observed CT win with the last scored event, or freeze end if there was none. Each side’s survivors split its change equally.',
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
  if (key === 'kast' || key === 'headshot_pct') return value.toFixed(1) + '%';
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
      ['headshot_pct', 'trades', 'kast', 'adr', 'wpa'].includes(key) ||
      key.endsWith('_wpa');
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

  exportCsv() {
    const keys = this.fields.slice(1).map(([key]) => key);
    const view = this.breakdown ? 'wpa' : 'stats';
    downloadCsv(
      'awpy-' + view + '-' + this.scope,
      playerRows(this.names, this.sorted, this.scope, keys),
    );
  }

  render() {
    const scope = (this.scope =
      this.filters.querySelector('input:checked').value);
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
    this.sorted = this.teams.map((team) => [...team].sort(compare));
    for (const [index, team] of this.sorted.entries()) {
      const body = this.table.createTBody();
      const heading = document.createElement('th');
      heading.scope = 'rowgroup';
      heading.colSpan = this.fields.length;
      heading.className = 'stats-team';
      const name = document.createElement('span');
      name.textContent = this.names[index];
      heading.append(name);
      body.insertRow().append(heading);
      for (const player of team) {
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
