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

export async function fetchProbabilityModel(kind) {
  const assets = {
    win: 'glm-round-win-v1.json',
    end: 'catboost-round-end-v2.json',
  };
  const url = new URL('./assets/models/' + assets[kind], import.meta.url);
  const response = await fetch(url);
  if (!response.ok) throw Error('Could not load the round-' + kind + ' model.');
  return response.json();
}

// Model a snapshot using the last observations available at this tick.
function latest(observations, tick) {
  if (!observations?.length) return null;
  let lo = 0,
    hi = observations.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (observations[mid][0] <= tick) lo = mid + 1;
    else hi = mid;
  }
  return observations[lo - 1]?.[1] ?? null;
}

function postplantFeatures(context, tick, elapsed) {
  const clock = latest(context?.clocks, tick);
  const movement = latest(context?.movement, tick);
  const remaining = clock ? clock.fuse - elapsed : null;
  const margin = clock?.margin;
  const eta = movement?.best_defuse_eta;
  return {
    bomb_seconds_left: remaining,
    defuse_seconds_left:
      remaining != null && margin != null ? remaining - margin : null,
    active_defuse_margin: margin ?? null,
    active_defuse_duration: clock?.length ?? null,
    nearest_ct_closing_speed: movement?.nearest_closing_speed ?? null,
    fastest_defuser_closing_speed: movement?.best_ct_closing_speed ?? null,
    new_defuse_margin:
      remaining != null && eta != null ? remaining - eta : null,
    defuse_eta_uses_nav:
      movement?.routed == null ? null : Number(movement.routed),
  };
}

export function snapshotFeatures(
  map,
  players,
  tick,
  freezeEnd,
  plant,
  rate,
  context,
) {
  const features = Object.create(null);
  features['map=' + map] = 1;
  features['phase=' + (plant ? 'bomb_planted' : 'bomb_not_planted')] = 1;
  features.time_since_phase_start = (tick - (plant?.tick ?? freezeEnd)) / rate;
  Object.assign(
    features,
    postplantFeatures(
      plant ? context : null,
      tick,
      features.time_since_phase_start,
    ),
  );
  if (plant) features['bombsite=' + plant.site] = 1;
  const located = plant && [plant.x, plant.y, plant.z].every(Number.isFinite);
  features.ct_distance_to_bomb = features.t_distance_to_bomb = null;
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
      if (features[key] == null || distance < features[key])
        features[key] = distance;
    }
  }

  return features;
}

export function predictRoundWin(model, features, planted) {
  const allTsEliminated =
    features.t_dead >= 5 && (features.t_live_hp ?? 0) === 0;
  if (
    model.uncontested_defuse &&
    planted &&
    allTsEliminated &&
    features.ct_live_hp > 0 &&
    features.defuse_in_progress &&
    features.active_defuse_duration > 0 &&
    features.active_defuse_margin > 0 &&
    features.bomb_seconds_left > 0
  )
    return model.uncontested_defuse.ct_probability;

  const fit = model.phases[planted ? 'bomb_planted' : 'bomb_not_planted'];
  const kits = features.ct_defuse_kits ?? 0;
  const left = features.defuse_seconds_left;
  const duration = features.active_defuse_duration;
  const margin = features.active_defuse_margin;
  const fuse = features.bomb_seconds_left;
  const feasible =
    features.defuse_in_progress &&
    [duration, left, fuse, margin].every(Number.isFinite) &&
    margin > 0 &&
    left > 0 &&
    left <= duration &&
    left < fuse;
  const values = {
    ...features,
    ct_any_defuse_kit: Number(kits > 0),
    ct_additional_defuse_kits: Math.max(0, kits - 1),
    all_ts_eliminated: Number(allTsEliminated),
    feasible_defuse_fraction_completed: feasible ? 1 - left / duration : 0,
  };
  let logit = fit.intercept;
  for (const [term, coefficient] of Object.entries(fit.coefficients)) {
    let value = values[term];
    if (term.startsWith('missing:')) {
      const observed = values[term.slice('missing:'.length)];
      value = Number(observed == null || Number.isNaN(observed));
    } else if (
      fit.impute?.[term] != null &&
      (!Number.isFinite(value) || value < 0)
    ) {
      value = fit.impute[term];
    }
    logit += coefficient * (value == null || Number.isNaN(value) ? 0 : value);
  }
  return 1 / (1 + Math.exp(-logit));
}

// The round-end CatBoost release encodes missing observations as -1 and absent counts as zero.
function predictRoundEnd(model, features) {
  const inputs = Float32Array.from(model.columns, (key) =>
    features[key] === null ? -1 : (features[key] ?? 0),
  );
  const logits = [...model.bias];
  for (const tree of model.trees) {
    let leaf = 0;
    for (let i = 0; i < tree.splits.length; i++) {
      const [column, border] = tree.splits[i];
      if (inputs[column] > Math.fround(border)) leaf |= 1 << i;
    }
    for (let i = 0; i < logits.length; i++) {
      logits[i] += model.scale * tree.leaves[leaf * logits.length + i];
    }
  }
  const max = Math.max(...logits);
  const weights = logits.map((logit) => Math.exp(logit - max));
  const sum = weights.reduce((a, b) => a + b, 0);
  return Object.fromEntries(
    model.classes.map((name, i) => [name, weights[i] / sum]),
  );
}

// Preserve the round-end model's mix of reasons within each winning side.
function roundOutcomes(raw, ct) {
  for (const [probability, reasons] of [
    [ct, ['bomb_defusal', 't_eliminated', 'time_ran_out']],
    [1 - ct, ['bomb_exploded', 'ct_eliminated']],
  ]) {
    const sum = reasons.reduce((total, key) => total + raw[key], 0);
    for (const key of reasons) raw[key] = (raw[key] / sum) * probability;
  }
  return raw;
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
  return (index, endModel) => {
    const tick = frames.ticks[index];
    if (tick == null || tick < start || tick >= end) return null;
    const players = frames.read(index);
    if (!players.length || players.some((p) => p.equipmentValue == null))
      return null;
    const features = snapshotFeatures(
      map,
      players,
      tick,
      start,
      plant && tick >= plant.tick ? plant : null,
      rate,
      round.postplant?.[plant?.tick],
    );
    const planted = plant && tick >= plant.tick;
    const ct = predictRoundWin(model, features, planted);
    return endModel
      ? {
          ct,
          outcomes: roundOutcomes(predictRoundEnd(endModel, features), ct),
        }
      : ct;
  };
}

export function roundProbabilities(model, map, frames, round, rate, endModel) {
  const score = roundScorer(model, map, frames, round, rate);
  if (!score) return [];
  const start = round.freeze_end_tick,
    end = round.end_tick;
  const ticks = new Set([end - 1]);
  const step = Math.max(1, Math.round(rate));
  for (let tick = start; tick < end; tick += step) ticks.add(tick);
  for (const event of round.events) {
    if (
      event.tick >= start &&
      event.tick < end &&
      ['kill', 'finish_plant'].includes(event.kind)
    )
      ticks.add(event.tick);
  }
  for (const event of round.events) {
    if (event.kind !== 'finish_plant') continue;
    for (const [tick] of round.postplant?.[event.tick]?.clocks ?? []) {
      if (tick >= start && tick < end) ticks.add(tick);
    }
  }
  const samples = [];
  for (const requested of [...ticks].sort((a, b) => a - b)) {
    const index = frames.lowerBound(requested),
      tick = frames.ticks[index];
    if (
      index > round.hi ||
      tick < start ||
      tick >= end ||
      samples.at(-1)?.tick === tick
    )
      continue;
    const prediction = score(index, endModel);
    if (prediction != null)
      samples.push(
        endModel ? { tick, ...prediction } : { tick, ct: prediction },
      );
  }
  return samples;
}

// Awpy-Python 3.7's attributed WPA, expressed in round-win units. Team-only
// shares have no player owner. The five signed categories include victim losses.
export const wpaComponents = [
  'damage_wpa',
  'flash_wpa',
  'bomb_wpa',
  'clock_wpa',
  'trade_wpa',
];

export function roundWpa(model, map, frames, round, rate, onSwing) {
  const score = roundScorer(model, map, frames, round, rate);
  if (!score || !round.attacks) return null;
  const { freeze_end_tick: start } = round;
  const decision = round.decision;
  const attacks = new Map(
    round.attacks
      .filter(({ tick }) => tick > start && tick <= round.end_tick)
      .map(({ tick, pairs }) => {
        // A lethal hit can appear in both Awpy datasets. Award its swing once.
        const unique = new Map(
          pairs.map((p) => [p.attacker + '/' + p.victim, p]),
        );
        return [tick, [...unique.values()]];
      }),
  );
  const plant = round.events.find(
    (e) =>
      e.kind === 'finish_plant' && e.tick > start && e.tick < round.end_tick,
  );
  const kills = new Map(
    round.events
      .filter((e) => e.kind === 'kill')
      .map((e) => [[e.tick, e.actor_id, e.target_id].join('/'), e]),
  );
  const ticks = new Set(attacks.keys());
  if (plant) ticks.add(plant.tick);
  if (decision) ticks.add(decision.tick);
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
  function snapshot(tick) {
    const i = frames.lowerBound(tick);
    return frames.ticks[i] === tick ? i : null;
  }
  function roster(tick, alive) {
    const i = snapshot(tick);
    const sides = { 2: [], 3: [] };
    if (i != null)
      for (const p of frames.read(i)) {
        if (sides[p.side] && !p.id.startsWith('bot/') && (!alive || p.hp > 0))
          sides[p.side].push(p.id);
      }
    return sides;
  }
  function split(ids, side, category, amount) {
    for (const id of ids) add(id, side, category, amount / ids.length);
  }
  let lastScored = start;
  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const ending = tick === decision?.tick ? decision.kind : null;
    const priorIndex = snapshot(ending === 'clock' ? lastScored : tick - 1);
    if (priorIndex == null) continue;
    const before = score(priorIndex);
    const index = snapshot(tick);
    const after = ending
      ? Number(round.winner === 3)
      : index == null
        ? null
        : score(index);
    if (before == null || after == null) continue;
    scoredTicks++;
    lastScored = tick;
    // One team swing per scored tick, before splitting credit across players.
    const swing = after - before;
    if (swing) onSwing?.({ tick, before, after, ending });
    if (ending === 'clock' || ending === 'explosion' || ending === 'defuse') {
      const sides = roster(
        ending === 'explosion' ? tick - 1 : tick,
        ending !== 'defuse',
      );
      if (sides[2].length && sides[3].length) {
        const category = ending === 'clock' ? 'clock_wpa' : 'bomb_wpa';
        split(sides[3], 3, category, swing);
        split(sides[2], 2, category, -swing);
      }
      continue;
    }
    if (tick === plant?.tick) {
      const cts = roster(tick, false)[3];
      if (!plant.actor_id || plant.mixed_combat || !cts.length) continue;
      split(cts, 3, 'bomb_wpa', swing);
      const helpers = Object.entries(plant.support ?? {});
      const pool = helpers.length ? -swing / 2 : 0;
      add(plant.actor_id, 2, 'bomb_wpa', -swing - pool);
      const totalWeight = helpers.reduce((sum, [, w]) => sum + w, 0);
      for (const [id, weight] of helpers)
        add(id, 2, 'bomb_wpa', (pool * weight) / totalWeight);
      continue;
    }
    const contacts = attacks.get(tick) ?? [];
    const pairs =
      ending === 'kill'
        ? contacts.filter(
            (p) =>
              p.attacker === decision.attacker && p.victim === decision.victim,
          )
        : contacts;
    const gaining = swing > 0 ? 3 : 2;
    const n = pairs.filter((p) => p.side === gaining).length;
    for (const { side, attacker, victim } of pairs) {
      const key = [tick, attacker, victim].join('/');
      const kill = kills.get(key);
      const traded =
        kill?.traded_death_tick != null &&
        kill.traded_death_tick >= start &&
        kill.traded_death_tick < tick;
      const category = traded ? 'trade_wpa' : 'damage_wpa';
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
