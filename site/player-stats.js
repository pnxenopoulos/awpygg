import { roundWpa, wpaComponents } from './win-probability.js';

const counters = [
  'kills',
  'headshot_kills',
  'deaths',
  'assists',
  'trades',
  'first_kills',
  'first_deaths',
  'flash_assists',
];

function total() {
  return {
    rounds: 0,
    kills: 0,
    headshot_kills: 0,
    headshot_pct: 0,
    deaths: 0,
    assists: 0,
    trades: 0,
    first_kills: 0,
    first_deaths: 0,
    flash_assists: 0,
    damage: 0,
    kastRounds: 0,
    adr: 0,
    kast: 0,
    wpa: null,
    multi: 0,
    k2: 0,
    k3: 0,
    k4: 0,
    k5: 0,
  };
}

function addShares(stats, shares) {
  for (const key of wpaComponents)
    stats[key] = (stats[key] ?? 0) + (shares[key] ?? 0);
  stats.wpa = wpaComponents.reduce((sum, key) => sum + stats[key], 0);
}

function countRound(stats, line) {
  stats.rounds++;
  for (const key of counters) stats[key] += line?.[key] ?? 0;
  stats.damage += line?.damage ?? 0;
  stats.kastRounds += Number(!line?.missed_kast);
  if (line?.kills >= 2) {
    stats.multi++;
    stats['k' + Math.min(5, line.kills)]++;
  }
  stats.adr = stats.damage / stats.rounds;
  stats.kast = (100 * stats.kastRounds) / stats.rounds;
  stats.headshot_pct = stats.kills
    ? (100 * stats.headshot_kills) / stats.kills
    : 0;
}

// Match the replay's bot identities when Steam IDs are absent.
function eventId(id, name) {
  return id && id !== '0' ? id : name ? 'bot/' + name : null;
}

export function swingRoster(teams, swings) {
  const players = new Map();
  for (const [team, rows] of teams.entries()) {
    for (const { id, name } of rows) {
      if (!players.has(id)) players.set(id, { id, name, team });
    }
  }
  // A knife round or a late substitution can have events without a stats row.
  for (const { events } of swings) {
    for (const e of events) {
      for (const [id, name] of [
        [e.actor_id, e.actor],
        [e.target_id, e.target],
      ]) {
        if (id && id !== '0' && !players.has(id))
          players.set(id, { id, name: name || id, team: null });
      }
    }
  }
  return [...players.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function filterSwings(swings, kind, roundIndex, playerId) {
  const rows = [];
  for (const row of swings) {
    if (roundIndex != null && row.index !== roundIndex) continue;
    if (!playerId && kind === 'all') {
      rows.push(row);
      continue;
    }
    // Match the role and event together. Two different players can make
    // a kill and a plant on the same tick, which has just one team swing.
    const events = row.events.filter((e) => {
      const actor = !playerId || eventId(e.actor_id, e.actor) === playerId;
      if (e.kind === 'kill') {
        const victim = !playerId || eventId(e.target_id, e.target) === playerId;
        if (kind === 'kill') return actor;
        if (kind === 'death') return victim;
        return (kind === 'both' || kind === 'all') && (actor || victim);
      }
      return (
        actor &&
        (kind === 'all' ||
          kind === e.kind ||
          (kind === 'both' && e.kind === 'finish_plant'))
      );
    });
    const pairs =
      kind === 'all'
        ? row.pairs?.filter(
            (p) => p.attacker === playerId || p.victim === playerId,
          )
        : null;
    if (events.length || pairs?.length) rows.push({ ...row, events, pairs });
  }
  return rows;
}

export function matchPlayerStats(
  metadata,
  rounds,
  frames,
  scoreboard,
  model,
  map = metadata.map,
) {
  const teams = [new Map(), new Map()];
  const players = new Map();
  const swings = [];
  for (const [index, round] of rounds.entries()) {
    // Keep the replay events even if the model can't score this tick. Events
    // on the same tick share a single probability change.
    const byTick = new Map();
    function swingAt(tick) {
      if (!byTick.has(tick)) {
        const row = { index, tick, events: [], gain: null };
        byTick.set(tick, row);
        swings.push(row);
      }
      return byTick.get(tick);
    }
    if (round.lo <= round.hi) {
      for (const event of round.events) {
        if (['kill', 'finish_plant', 'defuse'].includes(event.kind))
          swingAt(event.tick).events.push(event);
      }
    }
    if (round.is_knife_round) continue;
    const credits = roundWpa(
      model,
      map,
      frames,
      round,
      metadata.rate || 64,
      ({ tick, before, after, ending }) => {
        if (before === after && !byTick.has(tick)) return;
        const row = swingAt(tick);
        row.ending = ending;
        row.gain = Math.abs(after - before);
        if (row.gain > 0) {
          row.side = after > before ? 3 : 2;
          row.before = row.side === 3 ? before : 1 - before;
          row.after = row.side === 3 ? after : 1 - after;
        }
      },
    );
    for (const { tick, pairs } of round.attacks ?? []) {
      const swing = byTick.get(tick);
      if (swing) swing.pairs = pairs;
    }
    const { roster, teamsBySide } = scoreboard.rows[index];
    const participants = new Map();
    // Include quiet survivors and substitutions, even without a combat event.
    if (round.lo <= round.hi) {
      for (const p of [...frames.read(round.hi), ...roster])
        participants.set(p.id, p);
    }
    const lines = metadata.round_stats[index];
    for (const [id, line] of Object.entries(lines)) {
      if (!participants.has(id) && (line.side === 2 || line.side === 3))
        participants.set(id, { id, name: line.name || id, side: line.side });
    }
    function rowFor(id, name, side) {
      const team = teams[teamsBySide[side - 2]];
      if (!team.has(id))
        team.set(id, { id, name, match: null, ct: null, t: null });
      return team.get(id);
    }
    function totalsFor(row, side) {
      if (!players.has(row.id)) players.set(row.id, total());
      const field = side === 3 ? 'ct' : 't';
      return [
        (row[field] ??= total()),
        (row.match ??= total()),
        players.get(row.id),
      ];
    }
    for (const { id, name, side } of participants.values()) {
      const row = rowFor(id, name, side);
      if (id.startsWith('bot/')) continue;
      for (const stats of totalsFor(row, side)) {
        countRound(stats, lines[id]);
        if (credits && stats.wpa == null) addShares(stats, {});
      }
    }
    // Attribute on the side of the actual event, including helpers who left
    // before the next roster snapshot. This also preserves mid-round side changes.
    for (const [id, scopes] of credits ?? []) {
      const name = participants.get(id)?.name ?? lines[id]?.name ?? id;
      for (const [side, shares] of scopes) {
        for (const stats of totalsFor(rowFor(id, name, side), side))
          addShares(stats, shares);
      }
    }
  }
  swings.sort(
    (a, b) =>
      (b.gain ?? -1) - (a.gain ?? -1) || a.index - b.index || a.tick - b.tick,
  );
  return { teams: teams.map((team) => [...team.values()]), players, swings };
}
