import { roundWpa } from './win-probability.js';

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

function countRound(stats, line, wpa) {
  stats.rounds++;
  if (wpa != null) stats.wpa = (stats.wpa ?? 0) + wpa;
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
  for (const [index, round] of rounds.entries()) {
    if (round.is_knife_round) continue;
    const credits = roundWpa(model, map, frames, round, metadata.rate || 64);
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
    for (const { id, name, side } of participants.values()) {
      const team = teams[teamsBySide[side - 2]];
      let row = team.get(id);
      if (!row) {
        row = { id, name, match: null, ct: null, t: null };
        team.set(id, row);
      }
      // Awpy combat events cannot attribute a Steam ID to an anonymous bot.
      if (id.startsWith('bot/')) continue;
      const field = side === 3 ? 'ct' : 't';
      const wpa = credits ? (credits.get(id) ?? 0) : null;
      countRound((row[field] ??= total()), lines[id], wpa);
      countRound((row.match ??= total()), lines[id], wpa);
      if (!players.has(id)) players.set(id, total());
      countRound(players.get(id), lines[id], wpa);
    }
  }
  return { teams: teams.map((team) => [...team.values()]), players };
}
