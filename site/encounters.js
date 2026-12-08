// Connected opponent pairs form one fight while the same players are involved.
// Steam IDs stay strings throughout, including keys for simultaneous fights.
const compareIds = new Intl.Collator('en', { numeric: true }).compare;

function groups(edges) {
  const components = [];
  for (const { attacker, victim } of edges.values()) {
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

// Browser equivalent of awpy.encounters.find with its default one-second gap
// and observed contacts only. Each tick's hits precede its casualties.
export function roundEncounters(round, rate) {
  const start = round.freeze_end_tick;
  if (start == null || start > round.end_tick) return [];
  const attacks = new Map(
    round.attacks?.map(({ tick, pairs }) => [tick, pairs]),
  );
  const deaths = new Map();
  for (const e of round.events) {
    if (e.kind !== 'kill' || e.tick < start || !e.target_id) continue;
    if (!deaths.has(e.tick)) deaths.set(e.tick, []);
    deaths.get(e.tick).push(e);
  }
  const ticks = new Set([...attacks.keys(), ...deaths.keys(), round.end_tick]);
  const fights = [],
    edges = new Map(),
    active = new Map(),
    dead = new Set();
  const gap = Math.round(rate);
  function closeChanged(components, reason) {
    const remaining = new Set(components.map((ids) => ids.join('/')));
    for (const [key, fight] of active) {
      if (!remaining.has(key)) {
        fight.reason = reason;
        active.delete(key);
      }
    }
  }

  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const size = edges.size;
    for (const [key, edge] of edges)
      if (tick - edge.tick > gap) edges.delete(key);
    if (edges.size !== size) closeChanged(groups(edges), 'inactivity');

    const contacts = (attacks.get(tick) ?? []).filter(
      ({ attacker, victim }) => !dead.has(attacker) && !dead.has(victim),
    );
    for (const { attacker, victim } of contacts) {
      const key = [attacker, victim].sort().join('/');
      edges.set(key, { attacker, victim, tick });
    }
    const components = groups(edges);
    closeChanged(components, 'membership_change');
    const kills = deaths.get(tick) ?? [];
    const casualties = new Set(kills.map((e) => e.target_id));
    for (const members of components) {
      const key = members.join('/');
      let fight = active.get(key);
      if (contacts.some((c) => members.includes(c.attacker))) {
        if (!fight) {
          fight = {
            start: tick,
            end: tick,
            members,
            kills: 0,
            reason: 'round_end',
          };
          active.set(key, fight);
          fights.push(fight);
        }
        fight.end = tick;
        fight.kills += kills.filter(
          (e) =>
            members.includes(e.actor_id) &&
            e.side !== e.target_side &&
            contacts.some(
              (c) => c.attacker === e.actor_id && c.victim === e.target_id,
            ),
        ).length;
      }
      if (fight && members.some((id) => casualties.has(id))) {
        fight.end = tick;
        fight.reason = 'death';
        active.delete(key);
      }
    }
    if (casualties.size) {
      for (const id of casualties) dead.add(id);
      for (const [key, edge] of edges)
        if (casualties.has(edge.attacker) || casualties.has(edge.victim))
          edges.delete(key);
    }
  }
  return fights;
}
