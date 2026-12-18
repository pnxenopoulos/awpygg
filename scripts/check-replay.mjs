import { createHash } from 'node:crypto';
import { formatPlayerStat } from '../site/stats-table.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { csv, playerRows, encounterRows } from '../site/export.js';
import { roundEncounters } from '../site/encounters.js';
import { Frames, playbackWindow, roundWindows } from '../site/replay.js';
import {
  filterSwings,
  matchPlayerStats,
  swingRoster,
} from '../site/player-stats.js';
import { matchScoreboard, roundPhases } from '../site/scoreboard.js';
import { RoundEffects } from '../site/effects.js';
import {
  roundProbabilities,
  roundWpa,
  wpaComponents,
} from '../site/win-probability.js';
import { Demo, initSync } from '../site/pkg/awpygg.js';

const dir = new URL('../', import.meta.url);
const get = (path) => readFile(new URL(path, dir));
initSync({ module: await get('site/pkg/awpygg_bg.wasm') });
assert.throws(() => new Demo(new Uint8Array(16)));

assert.equal(formatPlayerStat('wpa', 1.45), '+1.45');
assert.equal(formatPlayerStat('wpa', -0.125), '-0.13');
assert.equal(formatPlayerStat('wpa', null), '—');

const meta = JSON.parse(await get('scripts/fixtures/mirage/index.json'));
const data = gunzipSync(await get('scripts/fixtures/mirage/frames.bin.gz'));
const frames = new Frames(
  data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
);
// The fixture keeps 17-digit string IDs to catch accidental number conversions.
for (const chunk of frames.chunks) {
  for (const { id, name } of chunk.players) {
    assert.ok(/^900000000000000\d{2}$/.test(id), 'Use a synthetic fixture ID');
    assert.ok(/^Player \d{2}$/.test(name), 'Use a synthetic fixture name');
  }
}
const rounds = roundWindows(meta, frames);
assert.equal(meta.map, 'de_mirage');
// Reference boundaries and counts from awpy.encounters.find on the same recording.
const encounterReference = JSON.parse(
  await get('scripts/fixtures/mirage/encounters.json'),
);
for (const [scale, expected] of Object.entries(encounterReference)) {
  const actual = rounds.flatMap((r) =>
    roundEncounters(r, meta.rate, scale).map((f) => [
      r.round_num,
      f.start,
      f.end,
      f.members,
      f.kills,
      f.trades,
      f.reason,
    ]),
  );
  assert.deepEqual(actual, expected, scale);
}
assert.deepEqual(
  rounds.map((r) => roundEncounters(r, meta.rate)),
  rounds.map((r) => roundEncounters(r, meta.rate, 'skirmish')),
);
const quiet = { freeze_end_tick: 1, end_tick: 200, attacks: [], events: [] };
assert.deepEqual(roundEncounters(quiet, 64), []);
const pair = (attacker, victim) => ({ attacker, victim });
const simultaneous = roundEncounters(
  {
    ...quiet,
    attacks: [
      { tick: 1, pairs: [pair('1', '2'), pair('3', '4')] },
      { tick: 97, pairs: [pair('1', '2')] },
      { tick: 98, pairs: [pair('3', '4')] },
    ],
  },
  64,
  'exchange',
);
assert.deepEqual(
  simultaneous.map(({ start, end, reason }) => [start, end, reason]),
  [
    [1, 97, 'inactivity'],
    [1, 1, 'inactivity'],
    [98, 98, 'inactivity'],
  ],
);

const openingKill = rounds[0].events.find(
  (e) => e.tick === 2639 && e.kind === 'kill',
);
assert.deepEqual(
  [
    openingKill.actor,
    openingKill.side,
    openingKill.target,
    openingKill.target_side,
  ],
  ['Player 02', 'counter-terrorist', 'Player 06', 'terrorist'],
);
const firstSmoke = meta.effects.bursts.find(
  (e) => e.tick === 2868 && e.kind === 'smoke',
);
assert.deepEqual(
  [firstSmoke.actor, firstSmoke.side],
  ['Player 03', 'counter-terrorist'],
);
assert.equal(rounds.length, 18);
assert.ok(
  rounds.every(
    (r) =>
      r.lo <= r.hi &&
      frames.ticks[r.lo] >= r.start &&
      frames.ticks[r.hi] <= r.end_tick,
  ),
);
assert.ok(
  frames.ticks.every((tick, i) => i === 0 || tick > frames.ticks[i - 1]),
);

// Sparse recordings can omit the exact tick that ended freeze time.
const sparse = { ticks: [20, 28, 32], lowerBound: Frames.prototype.lowerBound };
const sparseRound = { lo: 0, hi: 2, start: 20, freeze_end_tick: 25 };
assert.deepEqual(playbackWindow(sparseRound, sparse, false), {
  start: 28,
  lo: 1,
  liveLo: 1,
  hasFreeze: true,
});
assert.deepEqual(playbackWindow(sparseRound, sparse, true), {
  start: 20,
  lo: 0,
  liveLo: 1,
  hasFreeze: true,
});
for (const freezeEnd of [null, 40]) {
  assert.deepEqual(
    playbackWindow(
      { ...sparseRound, freeze_end_tick: freezeEnd },
      sparse,
      false,
    ),
    {
      start: 20,
      lo: 0,
      liveLo: 0,
      hasFreeze: false,
    },
  );
}
assert.deepEqual(
  playbackWindow(
    { ...sparseRound, start: 1, freeze_end_tick: 16 },
    sparse,
    false,
  ),
  {
    start: 20,
    lo: 0,
    liveLo: 0,
    hasFreeze: false,
  },
);

const score = matchScoreboard(meta, rounds, frames);
assert.deepEqual(score.names, ['Team A', 'Team B']);
assert.deepEqual(score.final, [5, 13]);
assert.equal(score.complete, true);
assert.equal(score.winner, 1);
assert.deepEqual(score.rows[11].score, [2, 10]);
assert.deepEqual(score.rows[12].halftime, [2, 10]);
assert.deepEqual(score.rows[12].score, [3, 10]);
// Match Awpy's freeze-end equipment totals, in T/CT order across halftime.
assert.deepEqual(score.rows[1].buys, [
  { label: 'Eco', value: 2700 },
  { label: 'Full buy', value: 20350 },
]);
assert.deepEqual(
  score.rows[12].buys.map((buy) => buy.label),
  ['Pistol', 'Pistol'],
);
assert.deepEqual(
  score.rows.map((r) => r.half),
  [...Array(12).fill(1), ...Array(6).fill(2)],
);
// A recording may stop while either side is ahead.
const partial = matchScoreboard(
  { ...meta, scoreboard: { ...meta.scoreboard, match_end: null } },
  rounds.slice(0, 12),
  frames,
);
assert.equal(partial.complete, false);
assert.equal(partial.winner, null);
const plantedRound = rounds[11];
assert.deepEqual(roundPhases(plantedRound), [
  {
    kind: 'freeze',
    start: plantedRound.start,
    end: plantedRound.freeze_end_tick,
  },
  { kind: 'planted', start: 94753, end: 96140 },
]);
// The game increments its OT counter on the last tick of regulation. The
// next round may start without switching sides. Read the phase during play.
const regulationEnd = rounds[11];
const otStart = rounds[12];
const samples = structuredClone(meta.scoreboard.samples);
samples[regulationEnd.end_tick].overtime = 1;
samples[otStart.freeze_end_tick].overtime = 1;
samples[otStart.freeze_end_tick].phase = 2;
const overtime = matchScoreboard(
  { ...meta, scoreboard: { samples } },
  [regulationEnd, otStart],
  frames,
);
assert.deepEqual(
  overtime.rows.map((r) => [r.ot, r.half]),
  [
    [0, 1],
    [1, 1],
  ],
);

// This snapshot catches wire layout changes between the Rust writer and JS reader.
const index = frames.lowerBound(18897);
assert.equal(frames.ticks[index], 18897);
const player = frames.read(index).find((p) => p.name === 'Player 05');
assert.deepEqual(
  [
    player.side,
    player.hp,
    player.x,
    player.y,
    player.weapon,
    player.primary,
    player.secondary,
  ],
  [3, 100, -1178.765869140625, -884.854248046875, 'awp', 'awp', 'usp_silencer'],
);
const knifeOut = frames
  .read(frames.lowerBound(17362))
  .find((p) => p.name === 'Player 05');
assert.deepEqual(
  [knifeOut.weapon, knifeOut.primary, knifeOut.secondary],
  ['knife_butterfly', 'awp', 'usp_silencer'],
);
// Native GLM predictions on Awpy snapshots include normalized outcome reasons and an active defuse.
const modelBytes = await get('site/assets/models/glm-round-win-v1.json');
const model = JSON.parse(modelBytes);
const endModel = JSON.parse(
  await get('site/assets/models/catboost-round-end-v2.json'),
);
const reference = JSON.parse(
  await get('scripts/fixtures/mirage/win-glm-v1.json'),
);
assert.equal(endModel.tag, 'model/catboost-round-end/v2.0.0');
assert.equal(endModel.sha256, reference.endModelSha256);
const predictions = new Map();
for (const r of rounds) {
  const live = roundProbabilities(
    model,
    meta.map,
    frames,
    r,
    meta.rate,
    endModel,
  );
  assert.ok(live.length > 0 && live.every((p) => p.tick < r.end_tick));
  for (const p of live) {
    const o = p.outcomes;
    assert.ok(
      Math.abs(o.bomb_defusal + o.t_eliminated + o.time_ran_out - p.ct) < 1e-12,
    );
    assert.ok(Math.abs(o.bomb_exploded + o.ct_eliminated - (1 - p.ct)) < 1e-12);
    predictions.set(p.tick, p);
  }
}
for (const {
  tick,
  ct_win_probability,
  ...outcomes
} of reference.nativePredictions) {
  const prediction = predictions.get(tick);
  assert.ok(Math.abs(prediction.ct - ct_win_probability) < 1e-12);
  for (const [name, expected] of Object.entries(outcomes)) {
    assert.ok(
      Math.abs(prediction.outcomes[name] - expected) < 1e-12,
      name + ' at ' + tick,
    );
  }
}
assert.deepEqual(
  roundProbabilities(
    model,
    meta.map,
    frames,
    { ...rounds[0], freeze_end_tick: null },
    meta.rate,
  ),
  [],
);
assert.equal(frames.ticks[index + 1], 18898);
// The native reference includes the defuse transition between regular samples.
assert.equal(reference.tag, 'model/glm-round-win/v1.0.0');
assert.equal(
  createHash('sha256').update(modelBytes).digest('hex'),
  reference.sha256,
);
// The outcome tick is a UI result. Scoring it would clear the defuse flag.
const delayed = {
  ...meta,
  rounds: [{ ...plantedRound, end_tick: plantedRound.end_tick + 8 }],
};
const [bounded] = roundWindows(delayed, frames);
assert.equal(bounded.end_tick, 96140);
const liveFrames = Object.create(frames);
liveFrames.read = (index) => {
  assert.ok(frames.ticks[index] < bounded.end_tick);
  return frames.read(index);
};
const corrected = roundProbabilities(
  model,
  meta.map,
  liveFrames,
  { ...bounded, postplant: reference.postplant },
  meta.rate,
);
for (const [tick, expected] of reference.samples) {
  assert.ok(
    Math.abs(corrected.find((s) => s.tick === tick)?.ct - expected) < 1e-12,
    'GLM CT probability at tick ' + tick,
  );
}
const attempt = corrected.filter((p) => p.tick >= 95820);
assert.ok(attempt.length >= 2 && attempt.every((p) => p.ct === 478 / 480));
assert.equal(attempt.at(-1).tick, bounded.end_tick - 1);
assert.ok(corrected.find((p) => p.tick === 94753).ct < 0.9);
const table = matchPlayerStats(meta, rounds, frames, score, model);
const stats = table.players.get(player.id);
assert.deepEqual(
  [stats.kills, stats.deaths, stats.assists, stats.rounds],
  [19, 9, 7, 18],
);
assert.equal(stats.adr.toFixed(1), '90.7');
assert.equal(stats.kast.toFixed(1), '77.8');
// Keep team membership stable at halftime and weight rates by recorded
// rounds on each side. The final-tick death also contributes to KAST.
assert.deepEqual(
  table.teams.map((team) => team.length),
  [5, 5],
);
const playerStats = table.teams[1].find((row) => row.id === player.id);
// Use total kills as the denominator, including when the side split is uneven.
assert.equal(stats.headshot_kills, 8);
assert.equal(stats.headshot_pct, 800 / 19);
for (const [scope, count, percentage] of [
  ['match', 8, '42.1%'],
  ['ct', 5, '33.3%'],
  ['t', 3, '75.0%'],
]) {
  assert.equal(playerStats[scope].headshot_kills, count);
  assert.equal(
    formatPlayerStat('headshot_pct', playerStats[scope].headshot_pct),
    percentage,
  );
}
const noKills = table.teams[0].find((row) => row.name === 'Player 06').t;
assert.equal(noKills.kills, 0);
assert.equal(noKills.headshot_kills, 0);
assert.equal(noKills.headshot_pct, 0);
// Reference shares from Awpy 3.7 wpa_events with the released GLM scorer.
const expectedWpa = JSON.parse(await get('scripts/fixtures/mirage/wpa.json'));
for (const row of table.teams.flat()) {
  for (const scope of ['match', 'ct', 't']) {
    for (const key of ['wpa', ...wpaComponents]) {
      assert.ok(
        Math.abs(row[scope][key] - (expectedWpa[row.id][scope][key] ?? 0)) <
          1e-9,
        row.name + ' ' + scope + ' ' + key,
      );
    }
  }
}
// Isolate a scored plant to exercise the shared, mixed, and unknown-planter cases.
const plant = plantedRound.events.find((e) => e.kind === 'finish_plant');
const plantOnly = (changes) =>
  roundWpa(
    model,
    meta.map,
    frames,
    {
      ...plantedRound,
      attacks: [],
      decision: null,
      events: [{ ...plant, ...changes }],
    },
    meta.rate,
  );
const full = plantOnly({ support: {} }).get(plant.actor_id).get(2).bomb_wpa;
const shared = plantOnly({ support: { helperA: 1, helperB: 3 } });
assert.notEqual(full, 0);
assert.equal(shared.get(plant.actor_id).get(2).bomb_wpa, full / 2);
assert.equal(shared.get('helperA').get(2).bomb_wpa, full / 8);
assert.equal(shared.get('helperB').get(2).bomb_wpa, (full * 3) / 8);
assert.equal(plantOnly({ mixed_combat: true }).size, 0);
assert.equal(plantOnly({ actor_id: null }).size, 0);
const unscored = matchPlayerStats(meta, rounds, frames, score);
assert.equal(unscored.players.get(player.id).wpa, null);
assert.deepEqual(
  [playerStats.ct.rounds, playerStats.ct.kills, playerStats.ct.trades, playerStats.ct.multi],
  [12, 15, 1, 4],
);
assert.deepEqual(
  [playerStats.t.rounds, playerStats.t.kills, playerStats.t.trades, playerStats.t.multi],
  [6, 4, 3, 1],
);
assert.deepEqual(
  [playerStats.ct.adr.toFixed(1), playerStats.t.adr.toFixed(1), playerStats.t.kast.toFixed(1)],
  ['102.1', '67.8', '66.7'],
);
assert.deepEqual(
  [
    stats.first_kills,
    stats.first_deaths,
    stats.flash_assists,
    stats.k2,
    stats.k3,
  ],
  [5, 1, 3, 2, 3],
);
assert.equal(
  table.teams[0].find((row) => row.name === 'Player 10').match.deaths,
  15,
);
const plantEffects = new RoundEffects(meta.effects, plantedRound, meta.rate);
assert.equal(plantEffects.at(94752).bomb, undefined);
assert.deepEqual(plantEffects.at(94753).bomb.position, [-1998, 431, -160]);
assert.equal(plantEffects.at(96140).bomb, undefined);
assert.equal(plantEffects.at(96139).bomb.site, 'B');
// Regression checks on a real exchange in round 3. Seeking must reconstruct
// the same utility and firing state in either direction.
const roster = frames.read(frames.lowerBound(18898));
const loadout = (name) => roster.find((p) => p.name === name);
assert.equal(loadout('Player 03').helmet, false);
assert.deepEqual(
  [loadout('Player 04').helmet, loadout('Player 04').armor, loadout('Player 04').grenades],
  [true, 93, [1, 1, 1, 0, 1, 0]],
);
assert.equal(loadout('Player 09').grenades[1], 2);

const effects = new RoundEffects(meta.effects, rounds[2], meta.rate);
const inFlight = effects.at(18898);
assert.equal(inFlight.areas.filter((a) => a.kind === 'smoke').length, 2);
assert.ok(inFlight.areas.find((a) => a.kind === 'fire').cells.length > 1);
assert.ok(inFlight.flights.find((f) => f.kind === 'he').trail.length > 1);
const detonation = effects.at(18963);
assert.ok(detonation.bursts.some((b) => b.kind === 'he' && b.progress === 0));
assert.ok(!detonation.flights.some((f) => f.kind === 'he'));
assert.deepEqual(effects.at(18898), inFlight);

const smoke = effects.areas.find(
  (a) => a.kind === 'smoke' && a.start === 17782,
);
const cloudAt = (t) =>
  effects.at(t).areas.some((a) => a.center === smoke.center);
assert.deepEqual(
  [
    cloudAt(smoke.start - 1),
    cloudAt(smoke.start),
    cloudAt(smoke.end),
    cloudAt(smoke.end + 1),
  ],
  [false, true, true, false],
);

const shooter = '90000000000000001';
assert.ok(!effects.at(19522).firing.has(shooter));
assert.ok(effects.at(19523).firing.has(shooter));
assert.equal(effects.at(19524).shotAges.get(shooter), 1 / meta.rate);
const recorded = new RoundEffects({
  ammo: [
    { id: '1', start: 70, end: 94, magazine: 1, reserve: 3 },
    { id: '2', start: 90, end: 112, magazine: 0, reserve: 0 },
    { id: '1', start: 95, end: 101, magazine: 20, reserve: 2 },
    { id: '1', start: 110, end: 113, magazine: 12, reserve: 1 },
  ],
  scopes: [
    { id: '1', start: 90, end: 99, fov: 40 },
    { id: '1', start: 100, end: 103, fov: 10 },
    { id: '2', start: 98, end: 112, fov: 15 },
  ],
  blinds: [[102, '1', 2.5], [108, '2', .25]],
  blasts: [400],
  bomb_actions: [
    { tick: 90, kind: 'drop', position: [6, 5, 4] },
    { tick: 100, kind: 'pickup' },
    { tick: 110, kind: 'start_plant', actor: '1' },
    { tick: 120, kind: 'interrupt_plant' },
    { tick: 140, kind: 'start_plant', actor: '2' },
    { tick: 340, kind: 'finish_plant' },
  ],
}, {
  start: 80, end_tick: 400,
  events: [{ tick: 340, kind: 'finish_plant', actor_id: '2', x: 1, y: 2, z: 3 }],
}, 64);
assert.equal(effects.ammoAt(shooter, 19523), null, 'No counts in older exports');
assert.equal(recorded.ammoAt('1', 94).magazine, 1);
assert.equal(recorded.ammoAt('1', 95).magazine, 20);
assert.equal(recorded.ammoAt('1', 95).reserve, 2);
assert.equal(recorded.ammoAt('2', 95).magazine, 0);
assert.equal(recorded.ammoAt('2', 95).reserve, 0);
assert.equal(recorded.ammoAt('1', 102), null, 'No stale counts between items');
assert.equal(recorded.ammoAt('1', 110).magazine, 12);
assert.equal(recorded.ammoAt('1', 94).reserve, 3, 'Seek back across reload');
assert.equal(recorded.at(89).scopes.size, 0);
assert.equal(recorded.at(90).scopes.get('1'), 40);
assert.equal(recorded.at(100).scopes.get('1'), 10);
assert.equal(recorded.at(103).scopes.get('2'), 15);
assert.equal(recorded.at(104).scopes.has('1'), false);
assert.equal(recorded.at(99).scopes.get('1'), 40);
assert.equal(plantEffects.at(94753).scopes.size, 0, 'Older recordings have no zoom metadata');
assert.deepEqual(recorded.at(95).dropped, [6, 5, 4]);
assert.equal(recorded.at(100).dropped, null);
assert.equal(recorded.at(101).flashes.size, 0);
assert.equal(recorded.at(115).flashes.size, 2);
assert.equal(recorded.at(115).planting.id, '1');
assert.equal(recorded.at(124).planting, undefined);
assert.equal(recorded.at(124).flashes.size, 1);
assert.deepEqual(recorded.at(240).planting, { id: '2', progress: .5 });
assert.equal(recorded.at(262).flashes.size, 0);
assert.deepEqual(recorded.at(399).bomb.position, [1, 2, 3]);
assert.deepEqual(recorded.at(400).bursts, [{ kind: 'bomb', at: [1, 2, 3], progress: 0 }]);
assert.equal(recorded.at(400).bomb, undefined);
assert.equal(recorded.at(115).flashes.get('1'), 1);

assert.ok(!effects.at(19522).firing.has(shooter));
// A scored tick appears once, even if a kill has multiple credit recipients.
assert.ok(table.swings.length > 10);
assert.equal(
  new Set(table.swings.map((s) => [s.index, s.tick].join('/'))).size,
  table.swings.length,
);
for (const [i, s] of table.swings.entries()) {
  assert.ok(s.before >= 0 && s.after <= 1 && s.before < s.after);
  assert.ok(Math.abs(s.after - s.before - s.gain) < 1e-12);
  assert.ok(i === 0 || s.gain <= table.swings[i - 1].gain);
  assert.ok(
    s.tick > rounds[s.index].freeze_end_tick &&
      s.tick <= rounds[s.index].end_tick,
  );
  if (s.ending) assert.equal(s.after, 1);
}
// Every kill and plant remains watchable, including when predictions fail.
for (const { swings } of [table, unscored]) {
  assert.equal(filterSwings(swings, 'both').length, 130);
  assert.equal(filterSwings(swings, 'kill').length, 123);
  assert.equal(filterSwings(swings, 'finish_plant').length, 7);
  for (const [i, round] of rounds.entries()) {
    const expected = round.events.filter((e) =>
      ['kill', 'finish_plant'].includes(e.kind),
    );
    const actual = filterSwings(swings, 'both', i)
      .sort((a, b) => a.tick - b.tick)
      .flatMap((row) => row.events);
    assert.deepEqual(actual, expected);
  }
}
assert.ok(unscored.swings.every((s) => s.gain === null));
assert.ok(filterSwings(table.swings, 'all').some((s) => !s.events.length));

// Follow a player across halftime and match the role on each event.
const swingPlayers = swingRoster(table.teams, table.swings);
assert.equal(swingPlayers.length, 10);
const followedId = swingPlayers.find((p) => p.name === 'Player 01').id;
for (const { swings } of [table, unscored]) {
  const forPlayer = (kind, round) => filterSwings(swings, kind, round, followedId);
  assert.equal(forPlayer('both').length, 23);
  assert.equal(forPlayer('kill').length, 12);
  assert.equal(forPlayer('death').length, 9);
  assert.equal(forPlayer('finish_plant').length, 2);
  assert.deepEqual(
    forPlayer('finish_plant', 14).map((s) => s.tick),
    [122600],
  );
  assert.equal(forPlayer('finish_plant', 0).length, 0);
  for (const { id } of swingPlayers) {
    const expected = rounds.flatMap((round) =>
      round.events.filter(
        (e) =>
          (e.kind === 'kill' && (e.actor_id === id || e.target_id === id)) ||
          (e.kind === 'finish_plant' && e.actor_id === id),
      ),
    );
    const actual = filterSwings(swings, 'both', null, id)
      .sort((a, b) => a.tick - b.tick)
      .flatMap((s) => s.events);
    assert.deepEqual(actual, expected);
  }
}
const involvement = filterSwings(table.swings, 'all', null, followedId);
assert.ok(involvement.some((s) => !s.events.length && s.pairs.length));
assert.ok(
  involvement.every(
    (s) =>
      s.events.some((e) => e.actor_id === followedId || e.target_id === followedId) ||
      s.pairs.some((p) => p.attacker === followedId || p.victim === followedId),
  ),
);
const simultaneousEvents = [
  {
    index: 0,
    tick: 1,
    events: [
      {
        kind: 'kill',
        actor_id: 'a',
        actor: 'Same',
        target_id: 'b',
        target: 'Same',
      },
      { kind: 'finish_plant', actor_id: 'c' },
    ],
  },
];
assert.equal(filterSwings(simultaneousEvents, 'kill', 0, 'b').length, 0);
assert.equal(filterSwings(simultaneousEvents, 'death', 0, 'a').length, 0);
assert.equal(
  filterSwings(simultaneousEvents, 'finish_plant', 0, 'a').length,
  0,
);
assert.equal(
  filterSwings(simultaneousEvents, 'both', 0, 'c')[0].events.length,
  1,
);

// A kill and plant on the same tick share a replay, even at zero change.
const flat = { intercept: 0, coefficients: {} };
const mixed = rounds.map((round) =>
  round === plantedRound
    ? {
        ...round,
        events: [...round.events, { kind: 'kill', tick: plant.tick }],
      }
    : round,
);
const unchanged = matchPlayerStats(meta, mixed, frames, score, {
  phases: { bomb_planted: flat, bomb_not_planted: flat },
});
const sharedTick = filterSwings(unchanged.swings, 'both').filter(
  (s) => s.tick === plant.tick,
);
assert.equal(sharedTick.length, 1);
assert.equal(sharedTick[0].gain, 0);
assert.deepEqual(
  sharedTick[0].events.map((e) => e.kind),
  ['finish_plant', 'kill'],
);
for (const scope of ['match', 'ct', 't']) {
  const rows = playerRows(score.names, table.teams, scope, [
    'kills',
    'headshot_kills',
    'headshot_pct',
    'wpa',
    'trade_wpa',
  ]);
  assert.equal(rows.length, 11);
  const p = table.teams[0][0];
  assert.deepEqual(rows[1], [
    score.names[0],
    scope,
    p.name,
    p.id,
    p[scope].rounds,
    p[scope].kills,
    p[scope].headshot_kills,
    p[scope].headshot_pct,
    p[scope].wpa,
    p[scope].trade_wpa,
  ]);
}
assert.equal(
  csv([['X,"Y"\nZ', '=1+1', ' @test', -0.1, null]]),
  '"X,""Y""\nZ","\'=1+1","\' @test",-0.1,\r\n',
);
for (const [scale, reference] of Object.entries(encounterReference)) {
  const rows = encounterRows(
    rounds,
    scale,
    (r, kind) => roundEncounters(r, meta.rate, kind),
    () =>
      new Map([
        [3, ['CT player']],
        [2, ['T player']],
      ]),
  );
  assert.deepEqual(
    rows.slice(1),
    reference.map(([r, start, end, ids, kills, trades, reason]) => [
      r,
      scale,
      start,
      end,
      'CT player',
      'T player',
      ids.join(' | '),
      kills,
      trades,
      reason,
    ]),
  );
}

console.log(
  'Verified replay data, GLM round-win predictions, per-player WPA, swings, CSV exports and all three encounter scales.',
);
