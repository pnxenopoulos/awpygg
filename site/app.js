import {
  Frames,
  roundWindows,
  playbackWindow,
  reasons,
  prettyMap,
  sideName,
  timecode,
} from './replay.js';
import { downloadCsv, encounterRows } from './export.js';
import { roundEncounters } from './encounters.js';
import { matchScoreboard } from './scoreboard.js';
import { EventTimeline, outcomeIcon, phaseNames } from './timeline.js';
import {
  fetchProbabilityModel,
  roundProbabilities,
} from './win-probability.js';
import { filterSwings, matchPlayerStats, swingRoster } from './player-stats.js';
import {
  StatsTable,
  formatPlayerStat,
  headshotFields,
  wpaField,
} from './stats-table.js';
import { attachTooltip } from './tooltip.js';
import { Radar } from './radar.js';
import { RoundEffects } from './effects.js';
import { grenadeKinds, itemName, itemUrl, updateAmmo } from './equipment.js';

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function image(src, cls = '') {
  const img = el('img', cls);
  img.src = src;
  img.alt = '';
  return img;
}
async function fetchFile(path) {
  const res = await fetch(path);
  if (!res.ok) throw Error('Could not load ' + path + ' (' + res.status + ').');
  return res;
}
const mapCatalog = fetchFile('./assets/game/maps.json').then((r) => r.json());
const dialog = $('open-dialog');
let metadata,
  frames,
  rounds = [],
  roundIndex = 0,
  frameIndex = -1,
  selected = null,
  transform,
  mapKey;
let worker = null,
  loadId = 0,
  animation = 0,
  playing = false,
  anchorTick = 0,
  anchorTime = 0;
let roundEffects, matchScore, playerStats, playback;
let showFreeze = false;
const modelRequests = new Map();
let winModel,
  endModel,
  winSamples = [];
const statsTable = new StatsTable(
  $('stats-table'),
  $('stats-filter'),
  $('stats-view'),
);
let activeReplay = null;
const timeline = new EventTimeline($('events'), $('phase-bands'), (tick) =>
  seekTick(frames.ticks[Math.min(round().hi, frames.lowerBound(tick))]),
);

let currentPlayers = [],
  playerRows = new Map(),
  teamRows = new Map();
const radar = new Radar($('canvas'), (id) => selectPlayer(id));
const scene = $('replay-3d');
let mapViewer, mapMesh, loadedMesh, sceneLoad;
const round = () => rounds[roundIndex];
const currentTick = () => frames.ticks[frameIndex];
const rate = () => metadata.rate || 64;
const shortTeam = (name) =>
  ({ 'B8 Esports': 'B8', 'Team Vitality': 'Vitality' })[name] ?? name;
const outcome = (r) => reasons[r.reason] ?? r.reason_name.replaceAll('_', ' ');
const toolButtons = ['play', 'next', 'previous', 'seek', 'speed'];
toolButtons.forEach((id) => ($(id).disabled = true));

function copyControl(button, status) {
  let timer;
  button.onclick = async () => {
    const value = button.value;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      if (button.value === value) window.prompt(button.title, value);
      return;
    }
    if (button.value !== value) return;
    clearTimeout(timer);
    status.textContent = 'Copied';
    timer = setTimeout(() => {
      status.textContent = '';
    }, 1800);
  };
  return (value) => {
    clearTimeout(timer);
    status.textContent = '';
    button.value = value ?? '';
    button.setAttribute('aria-description', button.value);
    button.querySelector('code').textContent = button.value;
    button.parentElement.hidden = !value;
  };
}
const setSteamId = copyControl($('steam-id'), $('steam-status'));

function observedSites(events) {
  const sites = new Map();
  for (const e of events) {
    if (
      e.kind !== 'finish_plant' ||
      !['A', 'B'].includes(e.site) ||
      ![e.x, e.y, e.z].every(Number.isFinite)
    )
      continue;
    const point = sites.get(e.site) ?? { name: e.site, x: 0, y: 0, z: 0, n: 0 };
    point.x += e.x;
    point.y += e.y;
    point.z += e.z;
    point.n++;
    sites.set(e.site, point);
  }
  return [...sites.values()].map((p) => ({
    ...p,
    x: p.x / p.n,
    y: p.y / p.n,
    z: p.z / p.n,
  }));
}

function loadProbabilityModel(kind) {
  if (!modelRequests.has(kind)) {
    const request = fetchProbabilityModel(kind).catch(() => {
      modelRequests.delete(kind);
      return null;
    });
    modelRequests.set(kind, request);
  }
  return modelRequests.get(kind);
}

async function showMatch(meta, buffer, mesh, fileName, token) {
  const [maps, model, endings] = await Promise.all([
    mapCatalog,
    loadProbabilityModel('win'),
    loadProbabilityModel('end'),
  ]);
  if (token !== loadId || !dialog.open) return;
  const decoded = new Frames(buffer);
  const windows = roundWindows(meta, decoded);
  const first = windows.findIndex((r) => r.lo <= r.hi);
  if (first < 0)
    throw Error('No player positions were recorded within a completed round.');
  stopPlayback();
  metadata = meta;
  winModel = model;
  endModel = endings;
  frames = decoded;
  rounds = windows;
  showFreeze = false;
  selected = null;
  frameIndex = -1;
  mapKey = (meta.map || 'Unknown')
    .split('/')
    .pop()
    .replace(/\.vpk$/i, '');
  const knownMap = Object.hasOwn(maps, mapKey);
  transform = knownMap ? maps[mapKey] : frames.worldTransform();
  mapMesh = mesh;
  loadedMesh = null;
  mapViewer?.clear('');
  document.querySelector('.map-mode').hidden = !mesh?.byteLength;
  setMapView(false);
  $('floor').hidden = !transform?.verticalsections?.lower;
  $('floor').value = 'upper';
  radar.sites = observedSites(meta.events);
  radar.update([], null, null);
  zoom(1);
  radar.configure(mapKey, transform);
  document.querySelector('.scenery').style.backgroundImage = knownMap
    ? 'url("./assets/game/scenery/' + mapKey + '.webp")'
    : 'none';
  document.querySelector('.match-badge')?.remove();
  if (knownMap)
    document
      .querySelector('.match-details')
      .before(image('./assets/game/badges/' + mapKey + '.svg', 'match-badge'));
  $('map-name').textContent = prettyMap(mapKey);
  $('stage-map').textContent = mapKey.toUpperCase();
  $('round-total').textContent = rounds.length + ' rounds';
  $('round-count').textContent = rounds.length;
  $('file-name').textContent = fileName;
  $('file-name').title = fileName;
  matchScore = matchScoreboard(meta, rounds, frames);
  playerStats = matchPlayerStats(
    meta,
    rounds,
    frames,
    matchScore,
    winModel,
    mapKey,
  );
  const names = matchScore.names.map(shortTeam);
  statsTable.setMatch(names, playerStats.teams);
  $('spatial-note').hidden =
    meta.plantSupportAvailable !== false ||
    !meta.events.some((e) => e.kind === 'finish_plant');
  setMatchTab('demo');
  const scores = matchScore.final;
  const title = $('match-title');
  title.replaceChildren(
    el('span', 'team-name', names[0]),
    el('span', 'match-score', scores ? scores.join(' – ') : 'vs'),
    el('span', 'team-name', names[1]),
  );
  title.setAttribute(
    'aria-label',
    [names[0], scores?.join(' to ') || 'versus', names[1]].join(' '),
  );
  $('match-result').textContent =
    matchScore.complete && scores
      ? matchScore.winner === null
        ? 'Final · Draw'
        : 'Final · ' + names[matchScore.winner] + ' won'
      : 'Recorded score';
  activeReplay = crypto.randomUUID();
  const url = new URL(location.href);
  url.searchParams.set('demo', 'local');
  history.pushState({ replay: activeReplay }, '', url);
  setView(true);
  buildRoster();
  showPlayerSummary(null);
  buildRoundList();
  $('encounter-round').replaceChildren(
    ...rounds.map((r, index) => {
      const option = new Option(
        String(r.round_num) + (r.is_knife_round ? ' (knife)' : ''),
        index,
      );
      option.disabled = r.lo > r.hi;
      return option;
    }),
  );
  setSwingPlayers(names);
  $('swing-event').value = 'both';
  $('swing-list').replaceChildren();
  $('swing-round').replaceChildren(
    new Option('All rounds', ''),
    ...Array.from($('encounter-round').options, (option) =>
      option.cloneNode(true),
    ),
  );
  chooseRound(first);
}

function buildRoundList() {
  const nav = $('round-list');
  const names = matchScore.names.map(shortTeam);
  const namedScore = (score) =>
    names[0] + ' ' + score.join('–') + ' ' + names[1];
  function heading(label, detail) {
    const h = el('div', 'round-group');
    h.append(el('strong', '', label));
    if (detail) h.append(el('small', '', detail));
    nav.append(h);
  }
  nav.replaceChildren();
  rounds.forEach((r, index) => {
    const row = matchScore.rows[index],
      prev = matchScore.rows[index - 1];
    if (!prev || row.ot !== prev.ot || row.half !== prev.half) {
      const period = row.half === 1 ? 'First half' : 'Second half';
      let detail = names.join(' / ');
      if (row.half === 2 && !row.ot) {
        const halftime = row.halftime ?? prev?.score;
        if (halftime) detail = 'Halftime · ' + namedScore(halftime);
      }
      if (row.ot && row.before) detail = namedScore(row.before);
      const label = row.ot ? 'Overtime ' + row.ot + ' · ' + period : period;
      heading(label, detail);
    }
    const button = el('button', 'round-row');
    button.disabled = r.lo > r.hi;
    const team = row.winner === null ? 'Draw' : names[row.winner];
    const side = r.winner === 3 ? 'ct' : r.winner === 2 ? 't' : '';
    const result = outcome(r);
    const reason = el('span', 'round-reason ' + side);
    reason.title = result;
    reason.append(outcomeIcon(r.reason));
    const win = el('span', 'winner ' + side);
    if (side) win.append(image('./assets/game/teams/' + side + '.svg'));
    win.append(el('span', 'round-result', team));
    button.title = [
      'Round ' + r.round_num,
      row.winner === null ? 'Draw' : team + ' won as ' + sideName(r.winner),
      result,
      row.score ? namedScore(row.score) : '',
      r.is_knife_round ? 'Knife round' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    button.setAttribute('aria-label', button.title);
    button.append(
      el('span', 'number', String(r.round_num).padStart(2, '0')),
      win,
      el('span', 'round-score', row.score?.join('–') ?? '—'),
      reason,
    );
    button.onclick = () => chooseRound(index);
    nav.append(button);
    if (
      index === rounds.length - 1 &&
      row.half === 1 &&
      row.endPhase === 4 &&
      row.score
    )
      heading('Halftime', namedScore(row.score));
  });
}

function chooseRound(index) {
  stopPlayback();
  roundIndex = index;
  const r = round();
  for (const [side, team] of teamRows) {
    const buy = matchScore.rows[index].buys[side - 2];
    team.buy.hidden = !buy;
    team.buy.textContent = buy?.label ?? '';
    team.buy.title = buy
      ? '$' + buy.value.toLocaleString('en-US') + ' in equipment at freeze end'
      : '';
  }
  roundEffects = new RoundEffects(metadata.effects, r, rate());
  for (const [n, button] of $('round-list')
    .querySelectorAll('.round-row')
    .entries())
    button.setAttribute('aria-current', String(n === index));
  $('timeline-round').textContent =
    'Round ' + String(r.round_num).padStart(2, '0');
  winSamples = r.probabilities ??= roundProbabilities(
    winModel,
    mapKey,
    frames,
    r,
    rate(),
    endModel,
  );
  configureTimeline();
  toolButtons.forEach((id) => ($(id).disabled = false));
  renderFrame(playback.liveLo, true);
}

function configureTimeline() {
  const r = round();
  playback = playbackWindow(r, frames, showFreeze);
  const expanded = playback.hasFreeze && showFreeze;
  const toggle = $('toggle-freeze');
  toggle.hidden = !playback.hasFreeze;
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.textContent = expanded ? 'Hide freeze time' : 'Show freeze time';
  $('freeze-key').hidden = !expanded;
  $('seek').min = playback.start;
  $('seek').max = r.end_tick;
  $('duration').textContent = timecode((r.end_tick - playback.start) / rate());
  timeline.setRound(
    r,
    roundEffects.bursts,
    roundEffects.phases,
    rate(),
    playback.start,
  );
  drawWinPlot();
}

$('toggle-freeze').onclick = () => {
  showFreeze = !showFreeze;
  configureTimeline();
  renderFrame(Math.max(playback.lo, frameIndex), true);
  if (playing) {
    anchorTick = currentTick();
    anchorTime = performance.now();
  }
};

function plotX(tick) {
  return 10 * timeline.percent(tick);
}

function drawWinPlot() {
  $('win-plot').hidden = !winSamples.length;
  if (!winSamples.length) return;
  const x = (sample) => plotX(sample.tick).toFixed(2);
  const y = (sample) => (100 * (1 - sample.ct)).toFixed(3);
  const first = winSamples[0],
    last = winSamples.at(-1);
  let line = 'M' + x(first) + ' ' + y(first);
  for (const sample of winSamples.slice(1))
    line += 'H' + x(sample) + 'V' + y(sample);
  $('win-line').setAttribute('d', line);
  $('win-ct-area').setAttribute('d', line + 'V100H' + x(first) + 'Z');
  $('win-t-area').setAttribute(
    'd',
    'M' + x(first) + ' 0H' + x(last) + 'V100H' + x(first) + 'Z',
  );
}

const outcomeLabels = {
  bomb_defusal: 'Bomb defusal',
  bomb_exploded: 'Bomb explosion',
  ct_eliminated: 'CTs eliminated',
  t_eliminated: 'Ts eliminated',
  time_ran_out: 'Time expired',
};

function percent(p) {
  if (p < 0.0005) return '<0.1%';
  if (p > 0.9995) return '>99.9%';
  return (100 * p).toFixed(p < 0.005 || p >= 0.995 ? 1 : 0) + '%';
}

const probabilityDetails = el('div', 'probability-details');
let displayedSample, displayedNote;
function updateProbabilityDetails() {
  probabilityDetails.replaceChildren(
    el('strong', '', 'Round outcomes · GLM win v1 / CatBoost end v2'),
  );
  if (!displayedSample?.outcomes) {
    probabilityDetails.append(
      el('p', '', displayedNote || 'Outcome estimates unavailable'),
    );
    return;
  }
  probabilityDetails.append(
    el(
      'small',
      '',
      'Sample tick ' + displayedSample.tick.toLocaleString('en-US'),
    ),
  );
  const list = el('dl');
  for (const [key, label] of Object.entries(outcomeLabels)) {
    list.append(
      el('dt', '', label),
      el('dd', '', percent(displayedSample.outcomes[key])),
    );
  }
  probabilityDetails.append(list);
}
attachTooltip($('win-info'), () => {
  updateProbabilityDetails();
  return probabilityDetails;
});

function showWinProbability(tick) {
  const ended = tick >= round().end_tick;
  const sample = ended ? null : winSamples.findLast((p) => p.tick <= tick);
  const ctLabel = sample ? 'CT ' + percent(sample.ct) : '';
  const tLabel = sample ? 'T ' + percent(1 - sample.ct) : '';
  const note = ended
    ? [2, 3].includes(round().winner)
      ? sideName(round().winner) + ' won'
      : 'Round ended'
    : sample
      ? ''
      : winSamples.length
        ? 'Starts at live play'
        : 'Unavailable';
  if (displayedSample !== sample || displayedNote !== note) {
    displayedSample = sample;
    displayedNote = note;
    if ($('win-info').hasAttribute('aria-describedby'))
      updateProbabilityDetails();
  }
  $('win-ct').textContent = ctLabel;
  $('win-t').textContent = tLabel;
  $('win-note').textContent = note;
  if (winSamples.length) {
    const x = plotX(tick);
    $('win-marker').setAttribute('x1', x);
    $('win-marker').setAttribute('x2', x);
  }
  return (
    'Win probability ' + (sample ? ctLabel + ', ' + tLabel : note.toLowerCase())
  );
}

// Both the plot and the range use the same tick scale and playhead.
const plot = $('win-plot');
function seekOnPlot(event) {
  const bounds = plot.getBoundingClientRect();
  const fraction = Math.max(
    0,
    Math.min(1, (event.clientX - bounds.left) / bounds.width),
  );
  seekTick(
    Math.round(playback.start + fraction * (round().end_tick - playback.start)),
  );
}
plot.onpointerdown = (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  plot.setPointerCapture(event.pointerId);
  $('seek').focus({ preventScroll: true });
  seekOnPlot(event);
};
plot.onpointermove = (event) => {
  if (plot.hasPointerCapture(event.pointerId)) seekOnPlot(event);
};

function buildRoster() {
  const root = $('roster-list');
  root.replaceChildren();
  playerRows = new Map();
  teamRows = new Map();
  for (const side of [3, 2]) {
    const block = el('section', 'team-block ' + (side === 3 ? 'ct' : 't'));
    const title = el('div', 'team-title');
    const status = el('small');
    const buy = el('span', 'round-buy');
    const count = el('span');
    status.append(buy, count);
    title.append(
      image('./assets/game/teams/' + sideName(side).toLowerCase() + '.svg'),
      el('strong', '', side === 3 ? 'Counter-Terrorists' : 'Terrorists'),
      status,
    );
    block.append(title);
    root.append(block);
    teamRows.set(side, { block, buy, count, title });
  }
}
function makePlayer(p) {
  const button = el('button', 'player');
  button.onclick = () => {
    if (scene.hidden) selectPlayer(p.id);
    else open3D(p.id);
  };
  const name = el('span', 'name', p.name),
    money = el('small'),
    gun = el('img', 'gun'),
    hp = el('span', 'health');
  const number = el('span'),
    bar = el('span', 'hp-bar'),
    fill = el('i');
  gun.alt = '';
  gun.onerror = () => {
    gun.hidden = true;
  };
  const ammo = el('span', 'ammo');
  const gear = el('span', 'gear');
  const armor = el('span', 'armor'),
    armorValue = el('span');
  armor.append(image(itemUrl('kevlar')), armorValue);
  const helmet = image(itemUrl('helmet'), 'helmet');
  const carried = el('span', 'carried-weapons');
  const nades = el('span', 'nades');
  gear.append(money, armor, helmet, carried, nades);
  bar.append(fill);
  hp.append(number, bar);
  button.append(name, gun, ammo, hp, gear);
  return {
    button,
    money,
    gun,
    ammo,
    number,
    fill,
    armor,
    armorValue,
    helmet,
    carried,
    nades,
    weapon: null,
    loadout: null,
  };
}
function updateGear(row, p) {
  row.armorValue.textContent = p.armor;
  row.armor.title = p.armor + ' armor';
  row.armor.classList.toggle('absent', p.armor === 0);
  row.helmet.classList.toggle('absent', !p.helmet);
  row.helmet.title =
    p.helmet === null
      ? 'Helmet unavailable'
      : p.helmet
        ? 'Helmet equipped'
        : 'No helmet';
  const primary = p.primary && p.primary !== p.weapon ? p.primary : '';
  const secondary = p.secondary && p.secondary !== p.weapon ? p.secondary : '';
  if (row.primary !== primary || row.secondary !== secondary) {
    row.primary = primary;
    row.secondary = secondary;
    row.carried.replaceChildren();
    const labels = [];
    for (const [slot, weapon] of [
      ['Primary', primary],
      ['Secondary', secondary],
    ]) {
      if (!weapon) continue;
      const icon = image(itemUrl(weapon), slot.toLowerCase());
      icon.alt = icon.title = slot + ' · ' + itemName(weapon);
      labels.push(icon.title);
      row.carried.append(icon);
    }
    row.carried.title = labels.join(', ');
  }
  const key = p.grenades?.join(',') ?? 'unknown';
  if (key === row.loadout) return;
  row.loadout = key;
  row.nades.replaceChildren();
  const items = [];
  for (const [i, count] of (p.grenades ?? []).entries()) {
    if (!count) continue;
    const kind = grenadeKinds[i];
    const slot = el('span', 'nade');
    slot.title = itemName(kind) + (count > 1 ? ' ×' + count : '');
    slot.append(image(itemUrl(kind)));
    if (count > 1) slot.append(el('b', '', String(count)));
    items.push(slot.title);
    row.nades.append(slot);
  }
  row.nades.title =
    items.join(', ') || (p.grenades ? 'No grenades' : 'Inventory unavailable');
  if (!items.length)
    row.nades.append(
      el('span', 'empty-gear', p.grenades ? 'No grenades' : '—'),
    );
}
const statFields = [
  ['kills', 'Kills'],
  ['deaths', 'Deaths'],
  ['assists', 'Assists'],
  ['adr', 'ADR', 'Average damage per round'],
  ['kast', 'KAST', 'Rounds with a kill, assist, survival or traded death'],
  wpaField,
  ...headshotFields,
];
function showPlayerSummary(player) {
  $('player-summary').hidden = !player;
  $('roster-list').hidden = !!player;
  $('player-count').hidden = !!player;
  $('roster-heading').textContent = player ? 'Player stats' : 'Players';
  setSteamId(player && !player.id.startsWith('bot/') ? player.id : null);
  if (!player) return;
  $('summary-name').textContent = player.name;
  const stats = playerStats.players.get(player.id);
  $('summary-unavailable').hidden = !!stats;
  const list = $('summary-values');
  list.replaceChildren();
  if (!stats) return;
  for (const [key, label, description] of statFields) {
    const cell = el('div', 'stat-' + key);
    const term = el('dt', '', label);
    if (description) term.title = description;
    cell.append(term, el('dd', '', formatPlayerStat(key, stats[key])));
    list.append(cell);
  }
}
function selectPlayer(id) {
  const previous = selected;
  const player =
    id === selected ? null : currentPlayers.find((p) => p.id === id);
  selected = player?.id ?? null;
  showPlayerSummary(player);
  renderRoster(currentPlayers);
  radar.update(currentPlayers, selected);
  updateScene();
  if (selected) {
    $('back-players').focus({ preventScroll: true });
    if (matchMedia('(max-width: 840px)').matches)
      $('player-summary').scrollIntoView({ block: 'nearest' });
  } else if (previous)
    playerRows.get(previous)?.button.focus({ preventScroll: true });
}
$('back-players').onclick = () => selectPlayer(null);
function renderRoster(players) {
  const in3D = !scene.hidden;
  const highlighted = in3D ? mapViewer?.followed : selected;
  const present = new Set(players.map((p) => p.id));
  for (const [id, row] of playerRows) {
    if (!present.has(id)) {
      row.button.remove();
      playerRows.delete(id);
    }
  }
  for (const side of [3, 2]) {
    const team = teamRows.get(side),
      group = players.filter((p) => p.side === side);
    const clan = group.map((p) => metadata.clans[p.id]).find(Boolean);
    const title = clan || sideName(side);
    if (team.title.title !== title) team.title.title = title;
    const alive =
      group.filter((p) => p.hp > 0).length + '/' + group.length + ' alive';
    if (team.count.textContent !== alive) team.count.textContent = alive;
    group.forEach((p, n) => {
      const row = playerRows.get(p.id) ?? makePlayer(p);
      playerRows.set(p.id, row);
      if (team.block.children[n + 1] !== row.button)
        team.block.insertBefore(row.button, team.block.children[n + 1] ?? null);
      // Movement is continuous. The loadout and accessible label rarely change.
      const previous = row.previous;
      const pressed = highlighted === p.id;
      if (
        previous &&
        previous.hp === p.hp &&
        previous.money === p.money &&
        previous.armor === p.armor &&
        previous.ammo === p.ammo &&
        previous.helmet === p.helmet &&
        previous.flags === p.flags &&
        previous.weapon === p.weapon &&
        previous.primary === p.primary &&
        previous.secondary === p.secondary &&
        previous.name === p.name &&
        row.in3D === in3D &&
        row.pressed === pressed &&
        row.loadout === (p.grenades?.join(',') ?? 'unknown')
      )
        return;
      row.previous = p;
      row.in3D = in3D;
      row.pressed = pressed;
      row.button.querySelector('.name').textContent = p.name;
      row.button.classList.toggle('dead', p.hp <= 0);
      row.button.setAttribute('aria-pressed', String(pressed));
      row.money.textContent = '$' + p.money.toLocaleString('en-US');
      updateGear(row, p);
      row.number.textContent = p.hp;
      row.fill.style.width = Math.min(100, p.hp) + '%';
      if (p.weapon !== row.weapon) {
        row.weapon = p.weapon;
        row.gun.hidden = !p.weapon;
        if (p.weapon) row.gun.src = itemUrl(p.weapon);
        else row.gun.removeAttribute('src');
      }
      row.gun.title = itemName(p.weapon);
      if (!previous || previous.ammo !== p.ammo) updateAmmo(row.ammo, p.ammo);
      row.button.title =
        p.name +
        ' · ' +
        p.hp +
        ' HP · ' +
        p.armor +
        ' armor · ' +
        itemName(p.weapon) +
        (p.ammo ? ' · ' + row.ammo.title : '') +
        (row.carried.title ? ' · ' + row.carried.title : '') +
        (p.flags & 1 ? ' · C4' : '') +
        (p.flags & 2 ? ' · Defuse kit' : '') +
        ' · ' +
        row.helmet.title +
        ' · ' +
        row.nades.title +
        (in3D ? ' · Follow in 3D' : ' · Player stats');
      row.button.setAttribute('aria-label', row.button.title);
    });
  }
  if ($('player-count').textContent !== String(players.length))
    $('player-count').textContent = players.length;
}

function renderFrame(index, force = false) {
  if (index === frameIndex && !force) return;
  frameIndex = index;
  const tick = currentTick(),
    r = round();
  currentPlayers = frames.read(index);
  for (const p of currentPlayers)
    p.ammo = p.hp && p.weapon ? roundEffects.ammoAt(p.id, tick) : null;
  const effects = roundEffects.at(tick);
  radar.update(currentPlayers, selected, effects);
  updateScene(effects);
  if (!selected) renderRoster(currentPlayers);
  $('tick').textContent = tick.toLocaleString('en-US');
  $('elapsed').textContent = timecode((tick - playback.start) / rate());
  $('seek').value = tick;
  $('seek').style.setProperty('--pct', timeline.percent(tick) + '%');
  $('seek').setAttribute(
    'aria-valuetext',
    'Tick ' +
      tick +
      ', ' +
      $('elapsed').textContent +
      ', ' +
      showWinProbability(tick),
  );
  const phase = roundEffects.phases.find(
    (span) => tick >= span.start && tick < span.end,
  );
  $('phase').textContent =
    index === r.hi ? outcome(r) : phase ? phaseNames[phase.kind] : 'In play';
  $('phase').dataset.phase = index === r.hi ? 'ended' : (phase?.kind ?? 'live');
  $('previous').disabled = index <= playback.lo;
  $('next').disabled = index >= r.hi;
}

function frameAt(tick) {
  return Math.max(
    playback.lo,
    Math.min(round().hi, frames.lowerBound(tick + 1) - 1),
  );
}
function seekTick(tick) {
  if (!round()) return;
  stopPlayback();
  renderFrame(frameAt(Number(tick)));
}
function step(direction) {
  if (!round()) return;
  stopPlayback();
  renderFrame(
    Math.max(playback.lo, Math.min(round().hi, frameIndex + direction)),
  );
}
function setPlayButton() {
  $('play')
    .querySelector('use')
    .setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
}
function stopPlayback() {
  playing = false;
  cancelAnimationFrame(animation);
  setPlayButton();
}
function togglePlayback() {
  if (!round()) return;
  if (playing) {
    stopPlayback();
    return;
  }
  if (frameIndex === round().hi) renderFrame(playback.lo);
  playing = true;
  setPlayButton();
  anchorTick = currentTick();
  anchorTime = performance.now();
  function advance(now) {
    if (!playing) return;
    const tick =
      anchorTick +
      Math.floor(
        ((now - anchorTime) / 1000) * rate() * Number($('speed').value),
      );
    renderFrame(frameAt(tick));
    if (frameIndex >= round().hi) stopPlayback();
    else animation = requestAnimationFrame(advance);
  }
  animation = requestAnimationFrame(advance);
}
$('speed').onchange = () => {
  if (playing) {
    anchorTick = currentTick();
    anchorTime = performance.now();
  }
};
$('play').onclick = togglePlayback;
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('seek').oninput = (e) => seekTick(e.target.value);
$('seek').onkeydown = (e) => {
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    step(e.key === 'ArrowRight' ? 1 : -1);
  }
};
document.addEventListener('keydown', (e) => {
  if (
    $('viewer').hidden ||
    $('demo-panel').hidden ||
    e.target.closest('[role=tablist]') ||
    document.querySelector('dialog[open]') ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)
  )
    return;
  if (e.code === 'Space' && e.target.tagName !== 'BUTTON') {
    e.preventDefault();
    togglePlayback();
  }
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    step(e.key === 'ArrowRight' ? 1 : -1);
  }
});
function updateScene(effects) {
  if (scene.hidden || !mapViewer || loadedMesh !== mapMesh || frameIndex < 0) return;
  const prior = Math.max(round().lo, frameIndex - 1);
  const previous = prior < frameIndex ? frames.read(prior) : [];
  mapViewer.setFrame(currentPlayers, previous, currentTick() / rate(), {
    frames, index: frameIndex, lo: round().lo, rate: rate(),
    effects: effects ?? roundEffects.at(currentTick()), showFov: radar.showFov,
  });
}
const coneButton = $('toggle-fov');
const flyButton = $('free-flight');
flyButton.onclick = () => mapViewer?.toggleFlight();
function syncCamera() {
  const flying = !mapViewer?.followed;
  flyButton.setAttribute('aria-pressed', String(flying));
  flyButton.title = flying && mapViewer?.lastFollowed
    ? 'Return to player POV' : 'Free flight';
  renderRoster(currentPlayers);
}
coneButton.onclick = () => {
  radar.showFov = !radar.showFov;
  coneButton.setAttribute('aria-pressed', String(radar.showFov));
  coneButton.title = (radar.showFov ? 'Hide' : 'Show') + ' field of view cones';
  if (scene.hidden) radar.draw();
  else updateScene();
};
function setMapView(use3d) {
  scene.hidden = !use3d;
  flyButton.hidden = !use3d;
  coneButton.setAttribute('aria-controls', use3d ? 'replay-3d' : 'canvas');
  $('stage').hidden = use3d;
  document.querySelector('.map-legend').hidden = use3d;
  $('view-radar').setAttribute('aria-pressed', String(!use3d));
  $('view-3d').setAttribute('aria-pressed', String(use3d));
}
$('view-radar').onclick = () => {
  setMapView(false);
  renderRoster(currentPlayers);
};
$('view-3d').onclick = () => open3D();
async function open3D(id) {
  if (selected) selectPlayer(null);
  setMapView(true);
  const mesh = mapMesh;
  try {
    const { MapViewer } = await import('./map3d/viewer.js');
    if (scene.hidden || mesh !== mapMesh) return;
    mapViewer ??= new MapViewer(scene, {
      replay: true,
      onCameraChange: syncCamera,
    });
    if (loadedMesh !== mesh) {
      loadedMesh = mesh;
      sceneLoad = mapViewer.load(mesh, transform, mapKey);
    }
    await sceneLoad;
    if (scene.hidden || mesh !== mapMesh) return;
    updateScene();
    if (id) {
      mapViewer.follow(id);
      if (matchMedia('(max-width: 840px)').matches)
        scene.scrollIntoView({ block: 'nearest' });
    } else syncCamera();
  } catch (error) {
    scene.textContent = 'Could not open the 3D view. ' + error.message;
  }
}
function zoom(value, pointer) {
  radar.setZoom(value, pointer);
  $('zoom-value').textContent = radar.zoom.toFixed(1) + '×';
  $('zoom-in').disabled = radar.zoom === 3;
  $('zoom-out').disabled = radar.zoom === 1;
}
$('zoom-in').onclick = () => zoom(radar.zoom + 0.5);
$('zoom-out').onclick = () => zoom(radar.zoom - 0.5);
$('recenter').onclick = () => zoom(1);
$('floor').onchange = () =>
  radar.configure(mapKey, transform, $('floor').value === 'lower');
$('stage').addEventListener(
  'wheel',
  (event) => {
    if (
      !event.deltaY ||
      event.ctrlKey ||
      event.metaKey ||
      event.target.closest('button, select')
    )
      return;
    if (
      (event.deltaY > 0 && radar.zoom === 1) ||
      (event.deltaY < 0 && radar.zoom === 3)
    )
      return;
    event.preventDefault();
    // Normalize line- and page-based mice to the same scale as pixel-based trackpads.
    let pixels = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) pixels *= 16;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE)
      pixels *= $('stage').clientHeight;
    zoom(radar.zoom * Math.exp(-pixels / 450), event);
  },
  { passive: false },
);
zoom(1);

function cancelParse() {
  loadId++;
  worker?.terminate();
  worker = null;
}
function beginLoad(name, status, steps) {
  cancelParse();
  stopPlayback();
  $('open-title').textContent = 'Opening demo';
  $('load-name').textContent = name;
  $('load-progress').hidden = false;
  $('load-progress').max = steps;
  $('load-progress').value = 0;
  $('load-status').textContent = status;
  $('close-dialog').setAttribute('aria-label', 'Cancel loading');
  if (!dialog.open) dialog.showModal();
  return loadId;
}
function updateLoad(status, progress) {
  $('load-progress').value = progress;
  $('load-status').textContent = status;
}
$('home-file').onclick = document.querySelector('.open-demo').onclick = () =>
  $('file').click();
$('close-dialog').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    cancelParse();
    if ($('viewer').hidden && location.search)
      history.replaceState(null, '', './');
  }
});
$('file').onchange = (e) => {
  const file = e.target.files[0];
  if (file) openFile(file);
  e.target.value = '';
};
function loadingError(err) {
  $('open-title').textContent = 'Could not open demo';
  $('load-progress').hidden = true;
  $('load-status').textContent = err;
  $('close-dialog').setAttribute('aria-label', 'Close');
}
function openFile(file) {
  const token = beginLoad(file.name, 'Reading the demo file…', 5);
  if (!/\.dem$/i.test(file.name)) {
    loadingError('Choose an uncompressed Counter-Strike 2 .dem file.');
    return;
  }
  // Overlap the model downloads with parsing. No models on the landing page.
  loadProbabilityModel('win');
  loadProbabilityModel('end');
  worker = new Worker(new URL('./worker.js', import.meta.url), {
    type: 'module',
  });
  worker.onmessage = async ({ data }) => {
    if (token !== loadId || !dialog.open) return;
    if (data.status) {
      updateLoad(data.status, data.progress);
      return;
    }
    worker.terminate();
    worker = null;
    if (data.error) {
      loadingError('Could not read this demo. ' + data.error);
      return;
    }
    try {
      await showMatch(data.metadata, data.frames, data.mesh, file.name, token);
      if (token === loadId) dialog.close();
    } catch (error) {
      if (token === loadId) loadingError(error.message);
    }
  };
  worker.onerror = (e) => {
    if (token !== loadId) return;
    worker.terminate();
    worker = null;
    loadingError(
      'Awpy could not finish parsing. ' +
        (e.message || 'The browser may have run out of memory.'),
    );
  };
  worker.postMessage(file);
}
for (const kind of ['dragover', 'drop'])
  window.addEventListener(kind, (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (kind === 'drop' && e.dataTransfer.files[0])
      openFile(e.dataTransfer.files[0]);
  });

const encounterReasons = {
  death: 'Player died',
  membership_change: 'Fights joined or split',
  inactivity: 'Contact lost',
  round_end: 'Round ended',
};

function fightsFor(r, scale) {
  r.encounters ??= {};
  return (r.encounters[scale] ??= roundEncounters(r, rate(), scale));
}

function fightPlayers(fight, i) {
  const index = Math.min(rounds[i].hi, frames.lowerBound(fight.start));
  const players = new Map(frames.read(index).map((p) => [p.id, p]));
  const sides = new Map([
    [3, []],
    [2, []],
  ]);
  for (const id of fight.members) {
    const p = players.get(id),
      stats = metadata.round_stats?.[i]?.[id];
    const side = p?.side === 3 || p?.side === 2 ? p.side : stats?.side;
    if (!sides.has(side)) sides.set(side, []);
    sides.get(side).push(p?.name || stats?.name || id);
  }
  return sides;
}

$('stats-csv').onclick = () => statsTable.exportCsv();
$('encounter-csv').onclick = () => {
  const scale = $('encounter-scale').value;
  downloadCsv(
    'awpy-' + (scale === 'skirmish' ? 'skirmishes' : scale + 's'),
    encounterRows(rounds, scale, fightsFor, fightPlayers),
  );
};

function showEncounters() {
  const r = round();
  $('encounter-round').value = roundIndex;
  const scale = $('encounter-scale').value;
  const fights = fightsFor(r, scale);
  const message = fights.length
    ? fights.length +
      (fights.length === 1 ? ' encounter' : ' encounters') +
      ' in round ' +
      r.round_num
    : 'No enemy encounters recorded in round ' + r.round_num;
  $('encounter-count').textContent = message;
  const list = $('encounter-list');
  list.replaceChildren();
  for (const fight of fights) {
    const index = Math.min(r.hi, frames.lowerBound(fight.start));
    const sides = fightPlayers(fight, roundIndex);
    const row = el('li'),
      button = el('button', 'encounter-row');
    button.type = 'button';
    const when = el(
      'span',
      'encounter-time',
      timecode((fight.start - playback.start) / rate()),
    );
    when.append(el('small', '', 'Tick ' + fight.start.toLocaleString('en-US')));
    const participants = el('span', 'encounter-players');
    for (const [side, names] of sides) {
      if (!names.length) continue;
      const group = el('span', side === 3 ? 'ct' : side === 2 ? 't' : '');
      group.append(
        el('small', '', side === 3 ? 'CT' : side === 2 ? 'T' : 'Player'),
        document.createTextNode(names.sort().join(', ')),
      );
      participants.append(group);
    }
    let result = fight.kills
      ? fight.kills + (fight.kills === 1 ? ' kill' : ' kills')
      : encounterReasons[fight.reason];
    if (fight.trades)
      result +=
        ' · ' + fight.trades + (fight.trades === 1 ? ' trade' : ' trades');
    button.append(
      when,
      participants,
      el('span', 'encounter-result', result),
      el('span', 'encounter-jump', 'View →'),
    );
    button.onclick = () => {
      setMatchTab('demo');
      seekTick(frames.ticks[index]);
      $('stage').focus({ preventScroll: true });
      $('map-panel').scrollIntoView({ block: 'nearest' });
    };
    row.append(button);
    list.append(row);
  }
}

$('encounter-scale').onchange = showEncounters;
$('encounter-round').onchange = (event) => {
  chooseRound(Number(event.target.value));
  showEncounters();
};

function setSwingPlayers(names) {
  const groups = [...names, 'Other players'].map((name) => {
    const group = el('optgroup');
    group.label = name;
    return group;
  });
  const players = swingRoster(playerStats.teams, playerStats.swings);
  for (const { id, name, team } of players) {
    const duplicate = players.some(
      (p) => p.id !== id && p.team === team && p.name === name,
    );
    const label = duplicate
      ? name + ' · ' + (id.startsWith('bot/') ? 'Bot' : id)
      : name;
    groups[team ?? names.length].append(new Option(label, id));
  }
  $('swing-player').replaceChildren(
    new Option('All players', ''),
    ...groups.filter((group) => group.childElementCount),
  );
  updateSwingTypes();
}

function updateSwingTypes() {
  const selectedPlayer = !!$('swing-player').value;
  const types = $('swing-event');
  types.querySelector('[value="both"]').textContent = selectedPlayer
    ? 'Kills, deaths & plants'
    : 'Kills & plants';
  if (!selectedPlayer && types.value === 'death') types.value = 'both';
  const death = types.querySelector('[value="death"]');
  death.hidden = death.disabled = !selectedPlayer;
}

function swingLabel({ index, ending, events, pairs = [] }) {
  const labels = [];
  if (ending === 'explosion') labels.push('Bomb exploded');
  if (ending === 'clock') labels.push('Time expired');
  for (const e of events) {
    if (e.kind === 'kill')
      labels.push((e.actor || 'World') + ' killed ' + (e.target || 'a player'));
    if (e.kind === 'finish_plant')
      labels.push(
        (e.actor || 'T') + ' planted' + (e.site ? ' on ' + e.site : ''),
      );
    if (e.kind === 'defuse') labels.push((e.actor || 'CT') + ' defused');
  }
  if (labels.length) return labels.join(' · ');
  if (!pairs?.length) return 'Damage exchange';
  const name = (id) =>
    metadata.round_stats[index]?.[id]?.name ||
    matchScore.rows[index].roster.find((p) => p.id === id)?.name ||
    'Player';
  return [
    ...new Set(
      pairs.map(
        ({ attacker, victim }) => name(attacker) + ' damaged ' + name(victim),
      ),
    ),
  ].join(' · ');
}

function showSwings() {
  const roundFilter = $('swing-round').value;
  const swings = filterSwings(
    playerStats.swings,
    $('swing-event').value,
    roundFilter === '' ? null : Number(roundFilter),
    $('swing-player').value,
  );
  const count = swings.length;
  const description = !winModel
    ? 'Win probability estimates are unavailable.'
    : 'Ranked by win probability gained in percentage points (pp).';
  $('swing-count').textContent = count
    ? count + (count === 1 ? ' replay' : ' replays') + ' · ' + description
    : 'No matching events in this selection.';
  const list = $('swing-list');
  list.scrollTop = 0;
  list.replaceChildren();
  const pct = (p) => (100 * p).toFixed(1) + '%';
  for (const swing of swings) {
    const { index, tick, side, before, after, gain } = swing;
    const r = rounds[index];
    const start = r.freeze_end_tick ?? r.start;
    const row = el('li');
    const button = el('button', 'encounter-row');
    button.type = 'button';
    const when = el(
      'span',
      'encounter-time',
      'R' + r.round_num + ' · ' + timecode((tick - start) / rate()),
    );
    when.append(el('small', '', 'Tick ' + tick.toLocaleString('en-US')));
    const detail = el('span', 'encounter-players');
    const odds = el('span', 'encounter-result');
    if (gain > 0) {
      const team = matchScore.rows[index].teamsBySide[side - 2];
      const color = side === 3 ? 'ct' : 't';
      detail.append(
        el(
          'strong',
          color,
          shortTeam(matchScore.names[team]) + ' · ' + sideName(side),
        ),
      );
      const points = gain * 100;
      odds.append(
        pct(before) + ' → ' + pct(after),
        el(
          'strong',
          'swing-gain ' + color,
          (points < 0.05 ? '<0.1' : '+' + points.toFixed(1)) + ' pp',
        ),
      );
    } else {
      odds.textContent = gain === 0 ? 'No change' : 'No estimate';
    }
    detail.append(el('span', '', swingLabel(swing)));
    button.append(when, detail, odds, el('span', 'encounter-jump', 'Watch →'));
    button.onclick = () => {
      setMatchTab('demo');
      if (tick < start) showFreeze = true;
      chooseRound(index);
      seekTick(
        Math.max(tick < start ? r.start : start, tick - Math.round(3 * rate())),
      );
      $('stage').focus({ preventScroll: true });
      $('map-panel').scrollIntoView({ block: 'nearest' });
      if (frameIndex < r.hi) togglePlayback();
    };
    row.append(button);
    list.append(row);
  }
}
$('swing-player').onchange = () => {
  updateSwingTypes();
  showSwings();
};
$('swing-event').onchange = $('swing-round').onchange = showSwings;

const matchTabs = ['demo', 'stats', 'encounters', 'swings'];
function setMatchTab(view) {
  for (const name of matchTabs) {
    const active = name === view;
    const tab = $(name + '-tab');
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $(name + '-panel').hidden = !active;
  }
  if (view !== 'demo') stopPlayback();
  if (view === 'encounters') showEncounters();
  // Keep the list and scroll position when returning from Watch.
  if (view === 'swings' && !$('swing-list').childElementCount) showSwings();
}
for (const [index, name] of matchTabs.entries()) {
  const tab = $(name + '-tab');
  tab.onclick = () => setMatchTab(name);
  tab.onkeydown = (event) => {
    const count = matchTabs.length;
    const target = {
      ArrowRight: matchTabs[(index + 1) % count],
      ArrowLeft: matchTabs[(index + count - 1) % count],
      Home: matchTabs[0],
      End: matchTabs.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    setMatchTab(target);
    $(target + '-tab').focus();
  };
}

function setView(showViewer) {
  $('home').hidden = showViewer;
  $('viewer').hidden = !showViewer;
  if (!showViewer) stopPlayback();
  window.scrollTo(0, 0);
}

function route() {
  cancelParse();
  for (const open of document.querySelectorAll('dialog[open]')) open.close();
  const target = new URL(location.href).searchParams.get('demo');
  if (
    target === 'local' &&
    activeReplay &&
    history.state?.replay === activeReplay
  ) {
    setView(true);
  } else {
    if (target) history.replaceState(null, '', './');
    setView(false);
  }
}

document.querySelector('.brand').onclick = (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (new URL(location.href).searchParams.has('demo'))
    history.pushState(null, '', './');
  route();
};
window.addEventListener('popstate', route);
route();
document.fonts.ready.then(() => radar.draw());
