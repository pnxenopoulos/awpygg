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
      if (![LEGACY_ROW_BYTES, 30, 34].includes(dict.rowBytes))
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

  read(index) {
    const view = this.data;
    const dict = this.chunks.findLast((chunk) => chunk.start <= index);
    let offset = this.offsets[index];
    const count = view.getUint16(offset, true);
    const hasModelFields = dict.rowBytes === 34;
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
        yaw: view.getInt16(offset + 18, true),
        money: view.getUint16(offset + 20, true),
        weapon: dict.weapons[view.getUint16(offset + 22, true)],
        primary: hasModelFields
          ? dict.weapons[view.getUint16(offset + 30, true)]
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
    const lo = frames.lowerBound(start);
    const hi = frames.lowerBound(r.end_tick + 1) - 1;
    return {
      ...r,
      start,
      lo,
      hi,
      shots: metadata.effects?.shots ?? {},
      attacks: attacks?.filter(
        ({ tick }) =>
          r.freeze_end_tick != null &&
          tick >= r.freeze_end_tick &&
          tick <= r.end_tick,
      ),
      events: metadata.events
        .filter((e) => e.tick >= start && e.tick <= r.end_tick)
        .sort((a, b) => a.tick - b.tick),
    };
  });
}
