// Treat demo-supplied strings as text, even when opened in a spreadsheet.
// Numeric fields (in particular negative WPA) must stay numeric.
function cell(value) {
  if (value == null) return '';
  if (typeof value === 'number')
    return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function csv(rows) {
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function downloadCsv(name, rows) {
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', csv(rows)], {
      type: 'text/csv;charset=utf-8',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function playerRows(names, teams, scope, keys) {
  const rows = [['team', 'scope', 'player', 'steam_id', 'rounds', ...keys]];
  for (const [i, team] of teams.entries()) {
    for (const player of team) {
      const stats = player[scope];
      rows.push([
        names[i],
        scope,
        player.name,
        player.id.startsWith('bot/') ? '' : player.id,
        stats?.rounds,
        ...keys.map((key) => stats?.[key]),
      ]);
    }
  }
  return rows;
}

export function encounterRows(rounds, scale, getFights, getPlayers) {
  const rows = [
    [
      'round',
      'scale',
      'start_tick',
      'end_tick',
      'ct_players',
      't_players',
      'participant_ids',
      'kills',
      'trades',
      'end_reason',
    ],
  ];
  for (const [i, round] of rounds.entries()) {
    if (round.lo > round.hi) continue;
    for (const fight of getFights(round, scale)) {
      const sides = getPlayers(fight, i);
      rows.push([
        round.round_num,
        scale,
        fight.start,
        fight.end,
        sides.get(3).join(' | '),
        sides.get(2).join(' | '),
        fight.members.join(' | '),
        fight.kills,
        fight.trades,
        fight.reason,
      ]);
    }
  }
  return rows;
}
