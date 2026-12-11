// A fight can gain or lose players while its active contacts stay connected.
// Steam IDs stay strings throughout, including keys for simultaneous fights.
const compareIds = new Intl.Collator('en', { numeric: true }).compare;

function groups(pairs) {
  const components = [];
  for (const { attacker, victim } of pairs) {
    const joined = new Set([attacker, victim]);
    for (let i = components.length - 1; i >= 0; i--) {
      const group = components[i];
      if (group.has(attacker) || group.has(victim)) {
        for (const id of group) joined.add(id);
        components.splice(i, 1);
      }
    }
    components.push(joined);
  }
  return components
    .map((group) => [...group].sort(compareIds))
    .sort((a, b) => compareIds(a[0], b[0]));
}

function liveGroups(edges, contacts) {
  const recent = [...edges.values()];
  return groups([...recent, ...contacts]).map((members) => ({
    members,
    owners: new Set(
      recent
        .filter((edge) => members.includes(edge.attacker))
        .map((edge) => edge.fight),
    ),
  }));
}

const pairKey = (a, b) => [a, b].sort().join('/');

// Both players must fire between the two contacts. The longest pause for
// either player, including the intervals at the two ends, must fit the gap.
function keptFiring(shots = [], start, end, gap) {
  let lo = 0,
    hi = shots.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (shots[mid] <= start) lo = mid + 1;
    else hi = mid;
  }
  let last = start;
  for (let i = lo; i < shots.length && shots[i] < end; i++) {
    const tick = shots[i];
    if (tick - last > gap) return false;
    last = tick;
  }
  return last > start && end - last <= gap;
}

function returnFire(attacks, shots, gap) {
  const lastPair = new Map(),
    lastSeen = new Map(),
    extensions = new Map();
  for (const tick of [...attacks.keys()].sort((a, b) => a - b)) {
    const pairs = attacks.get(tick);
    for (const { attacker, victim } of pairs) {
      const key = pairKey(attacker, victim),
        start = lastPair.get(key);
      if (
        start != null &&
        tick - start > gap &&
        [attacker, victim].every(
          (id) =>
            lastSeen.get(id) === start &&
            keptFiring(shots?.[id], start, tick, gap),
        )
      ) {
        extensions.set(start + ':' + key, tick);
      }
    }
    for (const { attacker, victim } of pairs) {
      lastPair.set(pairKey(attacker, victim), tick);
      lastSeen.set(attacker, tick);
      lastSeen.set(victim, tick);
    }
  }
  return extensions;
}

function joinExchanges(fights, links) {
  if (!links.length) return fights;
  const parents = new Map();
  function root(fight) {
    while (parents.has(fight)) fight = parents.get(fight);
    return fight;
  }
  for (const [a, b] of links) {
    const first = root(a),
      second = root(b);
    if (first !== second) parents.set(second, first);
  }
  const merged = new Map();
  for (const f of fights) {
    const id = root(f);
    const group = merged.get(id);
    if (!group) {
      merged.set(id, { ...f, contacts: [...f.contacts] });
      continue;
    }
    if (f.end > group.end || (f.end === group.end && f.reason === 'death')) {
      group.end = f.end;
      group.reason = f.reason;
    }
    group.members = [...new Set([...group.members, ...f.members])].sort(
      compareIds,
    );
    group.contacts.push(...f.contacts);
    group.kills += f.kills;
    group.trades += f.trades;
  }
  return [...merged.values()];
}

// Observed exchanges start at a hit. At each tick, hits precede casualties.
function splitExchanges(round, rate) {
  const start = round.freeze_end_tick;
  if (start == null || start > round.end_tick) return [];
  const attacks = new Map(
    round.attacks?.map(({ tick, pairs }) => [tick, pairs]),
  );
  const deaths = new Map();
  const deathTick = new Map();
  for (const e of round.events) {
    if (e.kind !== 'kill' || e.tick < start || !e.target_id) continue;
    if (!deaths.has(e.tick)) deaths.set(e.tick, []);
    deaths.get(e.tick).push(e);
    deathTick.set(e.target_id, e.tick);
  }
  for (const [tick, pairs] of attacks)
    attacks.set(
      tick,
      pairs.filter(
        ({ attacker, victim }) =>
          (deathTick.get(attacker) ?? Infinity) >= tick &&
          (deathTick.get(victim) ?? Infinity) >= tick,
      ),
    );
  const ticks = new Set([...attacks.keys(), ...deaths.keys(), round.end_tick]);
  const fights = [],
    edges = new Map();
  const gap = Math.round(rate * 1.5);
  const extensions = returnFire(attacks, round.shots, gap);
  const killOwner = new Map(),
    lastKill = new Map(),
    links = [];

  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const previous = new Set([...edges.values()].map((edge) => edge.fight));
    for (const [key, edge] of edges) if (tick > edge.expiry) edges.delete(key);

    const contacts = attacks.get(tick) ?? [];
    let components = liveGroups(edges, contacts);
    const successors = new Map();
    for (const { owners } of components)
      for (const fight of owners)
        successors.set(fight, (successors.get(fight) ?? 0) + 1);
    for (const fight of previous)
      if (!successors.has(fight) && fight.reason !== 'death')
        fight.reason = 'inactivity';

    // Preserve independent earlier fights when a new contact joins them.
    // After a genuine join or split, only fresh contacts start a new fight.
    const regrouped = new Set();
    for (const { owners } of components)
      for (const fight of owners)
        if (owners.size > 1 || successors.get(fight) > 1) regrouped.add(fight);
    if (regrouped.size) {
      for (const fight of regrouped) fight.reason = 'membership_change';
      for (const [key, edge] of edges)
        if (regrouped.has(edge.fight)) edges.delete(key);
      components = liveGroups(edges, contacts);
    }
    const kills = deaths.get(tick) ?? [];
    const casualties = new Set(kills.map((e) => e.target_id));
    const newKills = new Map();
    for (const { members, owners } of components) {
      let [fight] = owners;
      if (!fight) {
        fight = {
          start: tick,
          end: tick,
          members,
          contacts: [],
          kills: 0,
          trades: 0,
          reason: 'round_end',
        };
        fights.push(fight);
      }
      const evidence = contacts.filter((c) => members.includes(c.attacker));
      if (evidence.length) {
        fight.members = [...new Set([...fight.members, ...members])].sort(
          compareIds,
        );
        fight.contacts.push(...evidence.map((c) => ({ ...c, tick })));
        fight.end = tick;
        fight.reason = 'round_end';
        for (const { attacker, victim } of evidence) {
          for (const id of [attacker, victim]) {
            const previous = lastKill.get(id);
            lastKill.delete(id);
            if (
              previous &&
              tick - previous.tick <= gap &&
              previous.fight.end === previous.tick &&
              previous.tick < fight.start
            )
              links.push([previous.fight, fight]);
          }
          const key = pairKey(attacker, victim);
          const expiry = extensions.get(tick + ':' + key) ?? tick + gap;
          edges.set(key, { attacker, victim, expiry, fight });
        }
        for (const e of kills) {
          if (
            e.side === e.target_side ||
            !evidence.some(
              (c) => c.attacker === e.actor_id && c.victim === e.target_id,
            )
          )
            continue;
          fight.kills++;
          killOwner.set(tick + ':' + e.target_id, fight);
          newKills.set(e.actor_id, { tick, fight });
          const earlier = killOwner.get(
            e.traded_death_tick + ':' + e.traded_id,
          );
          if (earlier) {
            links.push([earlier, fight]);
            fight.trades++;
          }
        }
      }
      if (members.some((id) => casualties.has(id))) {
        fight.end = tick;
        fight.reason = 'death';
      }
    }
    if (casualties.size) {
      for (const [key, edge] of edges)
        if (casualties.has(edge.attacker) || casualties.has(edge.victim))
          edges.delete(key);
      const continuing = new Set([...edges.values()].map((edge) => edge.fight));
      for (const [id, kill] of newKills)
        if (!continuing.has(kill.fight)) lastKill.set(id, kill);
    }
  }
  return joinExchanges(fights, links);
}

// Awpy groups nearby combat first. Each utility-only exchange can attach to
// one combat neighbor, so a grenade cannot link two independent firefights.
function groupNearby(fights, gap, radius, sharedPlayer) {
  const combat = fights.map((f) => f.contacts.some((c) => !c.utility_only));
  // Restore the demo's Float32 coordinates before measuring on a spatial boundary.
  const contacts = fights.flatMap((f, i) =>
    f.contacts
      .filter((c) => c.position && (!combat[i] || !c.utility_only))
      .map((c) => ({ ...c, position: c.position.map(Math.fround), fight: i })),
  );
  contacts.sort((a, b) => a.tick - b.tick);
  const nearest = new Map();
  const links = [];
  let first = 0;
  for (let i = 0; i < contacts.length; i++) {
    const a = contacts[i];
    while (a.tick - contacts[first].tick > gap) first++;
    for (let j = first; j < i; j++) {
      const b = contacts[j];
      if (a.fight === b.fight || (a.utility_only && b.utility_only)) continue;
      if (
        sharedPlayer &&
        a.attacker !== b.attacker &&
        a.attacker !== b.victim &&
        a.victim !== b.attacker &&
        a.victim !== b.victim
      )
        continue;

      const dz = a.position[2] - b.position[2];
      if (Math.abs(dz) > 128) continue;
      const distance = Math.hypot(
        a.position[0] - b.position[0],
        a.position[1] - b.position[1],
        dz,
      );
      if (distance > radius) continue;
      if (combat[a.fight] && combat[b.fight]) {
        links.push([fights[a.fight], fights[b.fight]]);
        continue;
      }
      const [utility, neighbor] = combat[a.fight]
        ? [b.fight, a.fight]
        : [a.fight, b.fight];
      const time = a.tick - b.tick;
      const best = nearest.get(utility);
      if (
        !best ||
        time < best.time ||
        (time === best.time &&
          (distance < best.distance ||
            (distance === best.distance && neighbor < best.neighbor)))
      ) {
        nearest.set(utility, { time, distance, neighbor });
      }
    }
  }
  for (const [i, { neighbor }] of nearest)
    links.push([fights[i], fights[neighbor]]);
  return joinExchanges(
    fights.filter((_, i) => combat[i] || nearest.has(i)),
    links,
  );
}

export function roundEncounters(round, rate, scale = 'skirmish') {
  let fights = splitExchanges(round, rate);
  if (scale !== 'exchange')
    fights = groupNearby(fights, Math.round(rate * 4), 650, true);
  if (scale === 'episode')
    fights = groupNearby(fights, Math.round(rate * 8), 800, false);
  return fights.map(({ contacts, ...summary }) => summary);
}
