// Awpy's round_economy bands use the side's total equipment at freeze end.
function roundBuy(players, pistol) {
  if (
    !players.length ||
    players.some((p) => !Number.isFinite(p.equipmentValue))
  )
    return null;
  const value = players.reduce((sum, p) => sum + p.equipmentValue, 0);
  let label = 'Full buy';
  if (pistol) label = 'Pistol';
  else if (value < 5000) label = 'Eco';
  else if (value < 20000) label = 'Half buy';
  return { label, value };
}

// The game records scores by playing side. The viewer keeps the two match teams
// in a stable order even when the sides change at a halftime.
export function matchScoreboard(metadata, rounds, frames) {
  const names = [null, null];
  const members = new Map();
  const samples = metadata.scoreboard?.samples ?? {};
  let lastOrder = [0, 1];
  let lastHalf = 1,
    lastOt = 0;
  const rows = rounds.map((round, index) => {
    const liveTick =
      round.freeze_end_tick ?? round.start_tick ?? round.end_tick;
    const live = samples[liveTick],
      end = samples[round.score_tick ?? round.end_tick];
    const frame = Math.min(
      round.hi,
      Math.max(round.lo, frames.lowerBound(liveTick)),
    );
    const roster = round.lo <= round.hi ? frames.read(frame) : [];
    const sides = [2, 3].map((side) => roster.filter((p) => p.side === side));
    const labels = sides.map(
      (players, i) =>
        live?.teams[i]?.name ||
        players.map((p) => metadata.clans?.[p.id]).find(Boolean),
    );
    // Clan names identify named teams. For matchmaking teams, compare the
    // player IDs on each side against the team they belonged to last round.
    let nameMatches = 0;
    let rosterMatches = 0;
    for (const [side, players] of sides.entries()) {
      const team = labels[side] ? names.indexOf(labels[side]) : -1;
      if (team >= 0 && names[0] !== names[1])
        nameMatches += team === side ? 1 : -1;
      for (const { id } of players) {
        if (members.has(id)) rosterMatches += members.get(id) === side ? 1 : -1;
      }
    }
    const ot = live?.overtime ?? lastOt;
    const half = live?.phase === 3 ? 2 : live?.phase === 2 ? 1 : lastHalf;
    // Use the score at freeze end so a recording that starts mid-half does
    // not turn its first captured buy into a pistol round.
    const pistol =
      ot === 0 &&
      live?.teams.every(
        (team) => team && team.score === (half === 1 ? 0 : team.first_half),
      );
    const hasBuy =
      !round.is_knife_round && frames.ticks[frame] === round.freeze_end_tick;
    const matches = nameMatches || rosterMatches;
    let order = lastOrder;
    if (matches) order = matches > 0 ? [0, 1] : [1, 0];
    else if (index && half !== lastHalf && ot === lastOt)
      order = [lastOrder[1], lastOrder[0]];
    for (const [side, team] of order.entries()) {
      if (labels[side]) names[team] ??= labels[side];
      for (const { id } of sides[side]) members.set(id, team);
    }
    lastOrder = order;
    lastHalf = half;
    lastOt = ot;
    const stableScores = (source, key) => {
      const values = order.map((i) => source?.teams[i]?.[key]);
      return values.every(Number.isFinite) ? values : null;
    };
    return {
      roster,
      buys: sides.map((players) => (hasBuy ? roundBuy(players, pistol) : null)),
      teamsBySide: order,
      half,
      ot,
      winner:
        round.winner === 2 || round.winner === 3
          ? order[round.winner - 2]
          : null,
      before: stableScores(live, 'score'),
      score: stableScores(end, 'score'),
      halftime: stableScores(live, 'first_half'),
      endPhase: end?.phase,
    };
  });
  const last = rows.at(-1);
  const complete =
    (metadata.scoreboard?.match_end != null &&
      metadata.scoreboard.match_end >= rounds.at(-1).end_tick) ||
    [5, 7].includes(last.endPhase);
  const final = last.score;
  const surrender = [17, 18].includes(rounds.at(-1).reason);
  const winner =
    complete && final
      ? surrender
        ? last.winner
        : final[0] === final[1]
          ? null
          : Number(final[1] > final[0])
      : null;
  return {
    names: names.map((name, i) =>
      name && names[0] !== names[1] ? name : 'Team ' + (i + 1),
    ),
    rows,
    complete,
    final,
    winner,
  };
}

export function roundPhases(round) {
  const spans = [];
  if (round.freeze_end_tick > round.start)
    spans.push({
      kind: 'freeze',
      start: round.start,
      end: Math.min(round.end_tick, round.freeze_end_tick),
    });
  let planted = null;
  for (const event of round.events) {
    if (event.kind === 'finish_plant') planted ??= event.tick;
    if (event.kind === 'defuse' && planted !== null) {
      spans.push({ kind: 'planted', start: planted, end: event.tick });
      planted = null;
    }
  }
  if (planted !== null)
    spans.push({ kind: 'planted', start: planted, end: round.end_tick });
  return spans;
}
