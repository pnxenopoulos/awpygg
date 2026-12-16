import { grenadeKinds } from './equipment.js';
const LEGACY_ROW_BYTES = 24;
const decoder = new TextDecoder();

export class Frames {
  constructor(buffer) {
    this.data = new DataView(buffer);
    this.ticks = [];
    this.offsets = [];
    this.chunks = [];
    let offset = 0;
    while (offset < buffer.byteLength) {
      const dictSize = this.data.getUint32(offset, true);
      const bytes = this.data.getUint32(offset + 4, true);
      offset += 8;
      const dict = JSON.parse(
        decoder.decode(new Uint8Array(buffer, offset, dictSize)),
      );
      dict.rowBytes ??= LEGACY_ROW_BYTES;
      if (![LEGACY_ROW_BYTES, 30, 34, 36, 38].includes(dict.rowBytes))
        throw Error('Unsupported player frame format.');
      offset += dictSize;
      const end = offset + bytes;
      this.chunks.push({ start: this.ticks.length, ...dict });
      while (offset < end) {
        this.ticks.push(this.data.getInt32(offset, true));
        this.offsets.push(offset + 4);
        offset += 6 + dict.rowBytes * this.data.getUint16(offset + 4, true);
      }
      if (offset !== end) throw Error('Invalid frame data.');
    }
    if (!this.ticks.length) throw Error('No player positions were recorded.');
  }

  // First recorded frame at or after the requested tick.
  lowerBound(tick) {
    let low = 0;
    let high = this.ticks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.ticks[mid] < tick) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  worldTransform() {
    // Sample the match once to fit custom maps with no bundled overview.
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const step = Math.max(1, Math.floor(this.ticks.length / 512));
    for (let i = 0; i < this.ticks.length; i += step) {
      for (const p of this.read(i)) {
        if (!p.hp || p.x === -2147483648 || p.y === -2147483648) continue;
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
    }
    if (!Number.isFinite(minX)) return null;
    const span = Math.max(maxX - minX, maxY - minY, 100) * 1.12;
    return {
      positionOnly: true,
      pos_x: (maxX + minX - span) / 2,
      pos_y: (maxY + minY + span) / 2,
      scale: span / 1024,
    };
  }

  // Only the followed player needs the additional inventory history. Each
  // chunk starts with its own player slots and initial equipment snapshot.
  inventoryAt(index, id) {
    const dict = this.chunks.findLast((chunk) => chunk.start <= index);
    if (!dict.inventories) return '';
    const slot = dict.players.findIndex((p) => p.id === id);
    return dict.inventories[slot]?.findLast(([tick]) => tick <= this.ticks[index])?.[1] ?? '';
  }

  // Look back only through the current animation window. This avoids decoding
  // every player's whole loadout for each preceding tick during a POV seek.
  actionStart(index, lo, player, windowTicks) {
    for (let i = index - 1; i >= lo && this.ticks[index] - this.ticks[i] <= windowTicks; i--) {
      const dict = this.chunks.findLast((chunk) => chunk.start <= i);
      let offset = this.offsets[i];
      const count = this.data.getUint16(offset, true);
      offset += 2;
      let active;
      for (let n = 0; n < count; n++, offset += dict.rowBytes) {
        if (dict.players[this.data.getUint16(offset, true)].id === player.id && this.data.getUint8(offset + 3)) {
          active = dict.weapons[this.data.getUint16(offset + 22, true)];
          if (player.reloading && !(this.data.getUint8(offset + 5) & 128)) return this.ticks[i + 1];
          break;
        }
      }
      if (!active) break;
      if (active !== player.weapon) return this.ticks[i + 1];
    }
    return -Infinity;
  }

  read(index) {
    const view = this.data;
    const dict = this.chunks.findLast((chunk) => chunk.start <= index);
    let offset = this.offsets[index];
    const count = view.getUint16(offset, true);
    const hasModelFields = dict.rowBytes >= 34;
    const coordinate = (at) =>
      hasModelFields ? view.getFloat32(at, true) : view.getInt32(at, true);
    offset += 2;
    const players = new Map();
    for (let n = 0; n < count; n++, offset += dict.rowBytes) {
      const person = dict.players[view.getUint16(offset, true)];
      const state = {
        ...person,
        side: view.getUint8(offset + 2),
        hp: view.getUint8(offset + 3),
        armor: view.getUint8(offset + 4),
        flags: view.getUint8(offset + 5),
        helmet:
          dict.rowBytes > 24 ? Boolean(view.getUint8(offset + 5) & 4) : null,
        grenades:
          dict.rowBytes > 24
            ? grenadeKinds.map((_, i) => view.getUint8(offset + 24 + i))
            : null,
        x: coordinate(offset + 6),
        y: coordinate(offset + 10),
        z: coordinate(offset + 14),
        yaw: view.getInt16(offset + 18, true) / (dict.rowBytes >= 38 ? 100 : 1),
        pitch: dict.rowBytes >= 38 ? view.getInt16(offset + 36, true) / 100 : 0,
        crouched: Boolean(view.getUint8(offset + 5) & 16),
        walking: Boolean(view.getUint8(offset + 5) & 32),
        airborne: Boolean(view.getUint8(offset + 5) & 64),
        reloading: Boolean(view.getUint8(offset + 5) & 128),
        money: view.getUint16(offset + 20, true),
        weapon: dict.weapons[view.getUint16(offset + 22, true)],
        primary: hasModelFields
          ? dict.weapons[view.getUint16(offset + 30, true)]
          : null,
        secondary: dict.rowBytes >= 36
          ? dict.weapons[view.getUint16(offset + 34, true)]
          : null,
        equipmentValue: hasModelFields
          ? view.getUint16(offset + 32, true)
          : null,
      };
      // A pawn replacement can put two entities for one controller in a tick.
      if (!players.has(person.id) || state.hp > players.get(person.id).hp)
        players.set(person.id, state);
    }
    return [...players.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}

// Use the first recorded live frame even when the freeze-end tick is missing
// from the snapshots. A round with no live frames keeps its full recording.
export function playbackWindow(round, frames, showFreeze) {
  const firstLive = frames.lowerBound(round.freeze_end_tick ?? round.start);
  const hasLive = round.freeze_end_tick > round.start && firstLive <= round.hi;
  const liveLo = hasLive ? firstLive : round.lo;
  const hasFreeze = liveLo > round.lo;
  const collapsed = hasLive && !(showFreeze && hasFreeze);
  return {
    start: collapsed ? frames.ticks[liveLo] : round.start,
    lo: collapsed ? liveLo : round.lo,
    liveLo,
    hasFreeze,
  };
}

export const reasons = {
  1: 'Bomb exploded',
  7: 'Bomb defused',
  8: 'Elimination',
  9: 'Elimination',
  10: 'Draw',
  11: 'Hostages rescued',
  12: 'Time expired',
  17: 'Surrender',
  18: 'Surrender',
};
export const sideName = (side) =>
  side === 3 ? 'CT' : side === 2 ? 'T' : 'Draw';
export const prettyMap = (map) =>
  map === 'de_dust2'
    ? 'Dust II'
    : map
        .replace(/^(de|cs|ar)_/, '')
        .replaceAll('_', ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
export const timecode = (seconds) => {
  seconds = Math.max(0, Math.floor(seconds));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};

// A delayed game-rules update is only an elimination if the last losing-side
// death was an enemy kill and the losing roster was already wiped on that tick.
function roundDecision(r, events, frames, end) {
  const live = events.filter(
    (e) => e.tick > r.freeze_end_tick && e.tick <= end,
  );
  const defuse = live.find((e) => e.kind === 'defuse');
  if (defuse) return { kind: 'defuse', tick: defuse.tick };
  if (r.reason === 1) return { kind: 'explosion', tick: end };
  if (r.reason === 12) return { kind: 'clock', tick: end };
  if (r.reason !== 8 && r.reason !== 9) return null;
  const loser = r.winner === 3 ? 'terrorist' : 'counter-terrorist';
  const kill = live.findLast(
    (e) => e.kind === 'kill' && e.target_side === loser,
  );
  const winnerSide = r.winner === 3 ? 'counter-terrorist' : 'terrorist';
  if (
    !kill ||
    kill.side !== winnerSide ||
    !kill.actor_id ||
    !kill.target_id ||
    kill.actor_id === '0' ||
    kill.target_id === '0' ||
    kill.actor_id === kill.target_id
  )
    return null;
  if (kill.tick < end) {
    const i = frames.lowerBound(kill.tick);
    if (frames.ticks[i] !== kill.tick) return null;
    const losing = frames
      .read(i)
      .filter((p) => p.side === (r.winner === 3 ? 2 : 3));
    if (!losing.length || losing.some((p) => p.hp > 0)) return null;
  }
  return {
    kind: 'kill',
    tick: kill.tick,
    attacker: kill.actor_id,
    victim: kill.target_id,
  };
}

export function roundWindows(metadata, frames) {
  const attacks =
    metadata.attack_ticks &&
    Object.entries(metadata.attack_ticks).map(([tick, pairs]) => ({
      tick: Number(tick),
      pairs,
    }));
  return metadata.rounds.map((r, i) => {
    const start =
      r.start_tick ??
      r.freeze_end_tick ??
      (i ? metadata.rounds[i - 1].end_tick + 1 : frames.ticks[0]);
    const events = metadata.events
      .filter((e) => e.tick >= start && e.tick <= r.end_tick)
      .sort((a, b) => a.tick - b.tick);
    const blast =
      r.reason === 1 &&
      events.find(
        (e) => e.kind === 'bomb_exploded' && e.tick > r.freeze_end_tick,
      );
    const bound =
      blast?.tick ?? metadata.decision_ticks?.[r.round_num] ?? r.end_tick;
    const decision =
      r.freeze_end_tick == null
        ? null
        : roundDecision(r, events, frames, bound);
    const end = decision?.tick ?? bound;
    const lo = frames.lowerBound(start);
    const hi = frames.lowerBound(end + 1) - 1;
    return {
      ...r,
      end_tick: end,
      score_tick: r.end_tick,
      decision,
      postplant: metadata.postplant,
      start,
      lo,
      hi,
      shots: metadata.effects?.shots ?? {},
      attacks: attacks?.filter(
        ({ tick }) =>
          r.freeze_end_tick != null && tick >= r.freeze_end_tick && tick <= end,
      ),
      events: events.filter((e) => e.tick <= end),
    };
  });
}
