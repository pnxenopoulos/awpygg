// Feature definitions and one-hot encoding from cs2-win-prob's tabular release.
const rifles = new Set([
  'ak47',
  'aug',
  'famas',
  'galilar',
  'm4a1',
  'm4a1_silencer',
  'sg556',
]);
const smgs = new Set(['bizon', 'mac10', 'mp5sd', 'mp7', 'mp9', 'p90', 'ump45']);
const bands = ['0_24', '25_49', '50_74', '75_100'];
const outcomes = new Set([
  'bomb_defused',
  'terrorists_win',
  'ct_win',
  'target_bombed',
  'target_saved',
]);
const missingCoordinate = -2147483648;

function ctProbability(model, map, players, tick, freezeEnd, plant, rate) {
  const features = Object.create(null);
  features['map=' + map] = 1;
  features['phase=' + (plant ? 'bomb_planted' : 'bomb_not_planted')] = 1;
  features.time_since_phase_start = (tick - (plant?.tick ?? freezeEnd)) / rate;
  if (plant) features['bombsite=' + plant.site] = 1;
  const located = plant && [plant.x, plant.y, plant.z].every(Number.isFinite);
  features.ct_distance_to_bomb = features.t_distance_to_bomb = -1;
  function add(key, value = 1) {
    features[key] = (features[key] ?? 0) + value;
  }

  for (const p of players) {
    const side = p.side === 3 ? 'ct_' : 't_';
    if (p.hp <= 0) {
      add(side + 'dead');
      continue;
    }
    if (p.hp <= 100)
      add(side + 'health_' + bands[Math.min(3, Math.floor(p.hp / 25))]);
    if (p.armor <= 100)
      add(side + 'armor_' + bands[Math.min(3, Math.floor(p.armor / 25))]);
    add(side + 'live_hp', p.hp);
    add(side + 'equipment_value', p.equipmentValue);
    if (p.helmet) add(side + 'helmets');
    const [he, flash, smoke, molotov, incendiary] = p.grenades;
    add(side + 'he_grenades', he);
    add(side + 'flashbangs', flash);
    add(side + 'smoke_grenades', smoke);
    add(side + 'fire_grenades', molotov + incendiary);
    if (rifles.has(p.primary)) add(side + 'rifles');
    if (smgs.has(p.primary)) add(side + 'smgs');
    if (p.primary === 'awp') add(side + 'awps');
    if (p.side === 3 && p.flags & 2) add('ct_defuse_kits');
    if (p.side === 3 && plant && p.flags & 8) features.defuse_in_progress = 1;
    if (located && ![p.x, p.y, p.z].includes(missingCoordinate)) {
      const key = side + 'distance_to_bomb';
      const distance = Math.hypot(p.x - plant.x, p.y - plant.y, p.z - plant.z);
      if (features[key] < 0 || distance < features[key])
        features[key] = distance;
    }
  }

  const inputs = Float32Array.from(model.columns, (key) => features[key] ?? 0);
  let sum = 0;
  for (const tree of model.trees) {
    let leaf = 0;
    for (let i = 0; i < tree.splits.length; i++) {
      const [column, border] = tree.splits[i];
      if (inputs[column] > Math.fround(border)) leaf |= 1 << i;
    }
    sum += tree.leaves[leaf];
  }
  return 1 / (1 + Math.exp(-(model.scale * sum + model.bias)));
}

function roundScorer(model, map, frames, round, rate) {
  const start = round.freeze_end_tick,
    end = round.end_tick;
  if (
    !model ||
    start == null ||
    start > end ||
    round.is_knife_round ||
    !outcomes.has(round.reason_name) ||
    round.hi < round.lo
  )
    return null;
  const plant = round.events.find(
    (e) => e.kind === 'finish_plant' && e.tick >= start,
  );
  return (index) => {
    const tick = frames.ticks[index];
    const players = frames.read(index);
    if (!players.length || players.some((p) => p.equipmentValue == null))
      return null;
    return ctProbability(
      model,
      map,
      players,
      tick,
      start,
      plant && tick >= plant.tick ? plant : null,
      rate,
    );
  };
}

export function roundProbabilities(model, map, frames, round, rate) {
  const score = roundScorer(model, map, frames, round, rate);
  if (!score) return [];
  const start = round.freeze_end_tick,
    end = round.end_tick;
  const ticks = new Set([frames.ticks[round.hi]]);
  const step = Math.max(1, Math.round(rate));
  for (let tick = start; tick <= end; tick += step) ticks.add(tick);
  for (const event of round.events) {
    if (event.tick >= start && ['kill', 'finish_plant'].includes(event.kind))
      ticks.add(event.tick);
  }
  const samples = [];
  for (const requested of [...ticks].sort((a, b) => a - b)) {
    const index = frames.lowerBound(requested),
      tick = frames.ticks[index];
    if (index > round.hi || tick < start || samples.at(-1)?.tick === tick)
      continue;
    const ct = score(index);
    if (ct != null) samples.push({ tick, ct });
  }
  return samples;
}

// Awpy-Python 3.5's attributed WPA, expressed in round-win units. Team-only
// shares have no player owner. The five signed categories include victim losses.
export const wpaComponents = [
  'kill_wpa',
  'damage_wpa',
  'flash_wpa',
  'plant_wpa',
  'trade_wpa',
];

export function roundWpa(model, map, frames, round, rate) {
  const score = roundScorer(model, map, frames, round, rate);
  if (!score || !round.attacks) return null;
  const { freeze_end_tick: start } = round;
  const attacks = new Map(
    round.attacks
      .filter(({ tick }) => tick > start)
      .map(({ tick, pairs }) => [tick, pairs]),
  );
  const plant = round.events.find(
    (e) => e.kind === 'finish_plant' && e.tick > start,
  );
  const kills = new Map(
    round.events
      .filter((e) => e.kind === 'kill')
      .map((e) => [[e.tick, e.actor_id, e.target_id].join('/'), e]),
  );
  const ticks = new Set(attacks.keys());
  if (plant) ticks.add(plant.tick);
  const totals = new Map(),
    losses = new Map();
  let scoredTicks = 0;
  function add(id, side, category, amount) {
    if (!totals.has(id)) totals.set(id, new Map());
    const scopes = totals.get(id);
    if (!scopes.has(side)) scopes.set(side, {});
    const row = scopes.get(side);
    row[category] = (row[category] ?? 0) + amount;
  }
  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const index = frames.lowerBound(tick);
    if (frames.ticks[index] !== tick || frames.ticks[index - 1] !== tick - 1)
      continue;
    const before = score(index - 1),
      after = score(index);
    if (before == null || after == null) continue;
    scoredTicks++;
    const swing = after - before;
    if (tick === plant?.tick) {
      // A plant mixed with any combat assigns both sides' changes to teams.
      if (!plant.actor_id || plant.mixed_combat) continue;
      const helpers = Object.entries(plant.support ?? {});
      const pool = helpers.length ? -swing / 2 : 0;
      add(plant.actor_id, 2, 'plant_wpa', -swing - pool);
      const totalWeight = helpers.reduce((sum, [, w]) => sum + w, 0);
      for (const [id, weight] of helpers)
        add(id, 2, 'plant_wpa', (pool * weight) / totalWeight);
      continue;
    }
    const pairs = attacks.get(tick);
    const gaining = swing > 0 ? 3 : 2;
    const n = pairs.filter((p) => p.side === gaining).length;
    for (const { side, attacker, victim } of pairs) {
      const key = [tick, attacker, victim].join('/');
      const kill = kills.get(key);
      const traded =
        kill?.traded_death_tick != null &&
        kill.traded_death_tick >= start &&
        kill.traded_death_tick < tick;
      const category = traded ? 'trade_wpa' : kill ? 'kill_wpa' : 'damage_wpa';
      const share = side === gaining ? Math.abs(swing) / n : 0;
      let remainder = share;
      add(victim, side === 2 ? 3 : 2, category, -share);
      if (kill) {
        losses.set(key, share);
        if (kill.flashers?.length) {
          const pool = share * 0.25;
          for (const id of kill.flashers)
            add(id, side, 'flash_wpa', pool / kill.flashers.length);
          remainder -= pool;
        }
        if (traded) {
          const loss = losses.get(
            [kill.traded_death_tick, victim, kill.traded_id].join('/'),
          );
          if (loss != null) {
            const recovery = Math.min(remainder, loss) / 2;
            add(kill.traded_id, side, 'trade_wpa', recovery);
            remainder -= recovery;
          }
        }
      }
      add(attacker, side, category, remainder);
    }
  }
  return scoredTicks || !ticks.size ? totals : null;
}
