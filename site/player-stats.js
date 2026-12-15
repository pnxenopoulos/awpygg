import { roundWpa, wpaComponents } from './win-probability.js';

const counters = [
  'kills',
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
    if (round.is_knife_round) continue;
    const credits = roundWpa(
      model,
      map,
      frames,
      round,
      metadata.rate || 64,
      (swing) => {
        const { before, after } = swing;
        const side = after > before ? 3 : 2;
        swings.push({
          index,
          tick: swing.tick,
          ending: swing.ending,
          side,
          before: side === 3 ? before : 1 - before,
          after: side === 3 ? after : 1 - after,
          gain: Math.abs(after - before),
        });
      },
    );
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
  swings.sort((a, b) => b.gain - a.gain);
  return { teams: teams.map((team) => [...team.values()]), players, swings };
}
