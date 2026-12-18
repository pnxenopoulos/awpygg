import { roundPhases } from './scoreboard.js';
import { drawItemIcon } from './equipment.js';

// All durations use demo ticks. The same seek gives exactly the same map overlay.
function upperBound(rows, tick, time) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time(rows[mid]) <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const sampleTick = (p) => p[0];
const shotTick = (t) => t;
const startTick = (interval) => interval.start;

export class RoundEffects {
  constructor(data, round, rate) {
    this.phases = roundPhases(round);
    this.bombs = this.phases
      .filter((p) => p.kind === 'planted')
      .flatMap((phase) => {
        const plant = round.events.find(
          (e) => e.kind === 'finish_plant' && e.tick === phase.start,
        );
        const position = data?.plant_positions?.[phase.start] ?? [
          plant.x,
          plant.y,
          plant.z,
        ];
        return position.every(Number.isFinite)
          ? [{ ...phase, position, site: plant.site }]
          : [];
      });
    this.blinds = (data?.blinds ?? []).filter(([tick]) => tick >= round.start && tick <= round.end_tick);
    this.blasts = (data?.blasts ?? []).filter((t) => t >= round.start && t <= round.end_tick);
    this.actions = (data?.bomb_actions ?? []).filter((e) => e.tick >= round.start && e.tick <= round.end_tick);
    this.plants = round.events.filter((e) => e.kind === 'finish_plant');
    this.start = round.start;
    this.rate = rate;
    const overlaps = (effect) =>
      effect.start <= round.end_tick && effect.end >= round.start;
    this.scopes = (data?.scopes ?? []).filter(overlaps);
    this.ammo = new Map();
    for (const interval of data?.ammo ?? []) {
      if (!overlaps(interval)) continue;
      if (!this.ammo.has(interval.id)) this.ammo.set(interval.id, []);
      this.ammo.get(interval.id).push(interval);
    }
    this.areas = (data?.areas ?? []).filter(overlaps);
    this.tracks = (data?.flights ?? []).filter(overlaps);
    this.bursts = (data?.bursts ?? []).filter(
      (e) => e.tick >= round.start && e.tick <= round.end_tick,
    );
    this.shots = Object.entries(data?.shots ?? {});
  }

  ammoAt(id, tick) {
    const rows = this.ammo.get(id);
    if (!rows) return null;
    const row = rows[upperBound(rows, tick, startTick) - 1];
    return row && tick <= row.end ? row : null;
  }

  at(tick) {
    const active = (effect) => effect.start <= tick && tick <= effect.end;
    const scopes = new Map();
    for (const interval of this.scopes)
      if (active(interval)) scopes.set(interval.id, interval.fov);
    const areas = this.areas.filter(active).map((area) => {
      const changes = area.cells ?? [];
      const index = upperBound(changes, tick, sampleTick) - 1;
      return {
        kind: area.kind,
        center: area.center,
        age: (tick - area.start) / this.rate,
        remaining: (area.end - tick) / this.rate,
        cells: changes[index]?.[1],
      };
    });
    const flights = [], throws = new Map();
    for (const track of this.tracks) {
      const until = (track.start - tick) / this.rate;
      if (track.thrower && until > -.3 && until <= .38 && !throws.has(track.thrower))
        throws.set(track.thrower, until);
      if (!active(track)) continue;
      const stop = upperBound(track.points, tick, sampleTick);
      if (!stop) continue;
      const start = upperBound(
        track.points,
        tick - this.rate * 0.7,
        sampleTick,
      );
      flights.push({
        kind: track.kind,
        head: track.points[stop - 1],
        trail: track.points.slice(start, stop),
      });
    }
    const bursts = this.bursts
      .filter((e) => e.tick <= tick && tick - e.tick < this.rate * 0.45)
      .map((e) => ({ ...e, progress: (tick - e.tick) / (this.rate * 0.45) }));
    const firing = new Set(), shotAges = new Map(), flashes = new Map();
    for (const [start, id, duration] of this.blinds) {
      const age = (tick - start) / this.rate;
      if (age < 0 || age >= duration) continue;
      const opacity = Math.min(1, (duration - age) / 1.35) * Math.min(1, .35 + age * 6);
      flashes.set(id, Math.max(flashes.get(id) ?? 0, opacity));
    }
    for (const [id, ticks] of this.shots) {
      const last = ticks[upperBound(ticks, tick, shotTick) - 1];
      if (last >= this.start) {
        const age = (tick - last) / this.rate;
        shotAges.set(id, age);
        if (age < .1) firing.add(id);
      }
    }
    const blast = this.blasts.find((t) => t <= tick);
    const bomb = blast == null ? this.bombs.find((b) => tick >= b.start && tick < b.end) : undefined;
    if (blast != null && tick - blast < this.rate) {
      const planted = this.bombs.find((b) => b.start <= blast);
      if (planted) bursts.push({ kind: 'bomb', at: planted.position, progress: (tick - blast) / this.rate });
    }
    const action = this.actions.findLast((e) => e.tick <= tick);
    const dropped = action?.kind === 'drop' && !bomb && blast == null ? action.position : null;
    const plant = this.plants.find((e) => e.tick > tick && e.tick - tick <= 3.2 * this.rate);
    let planting;
    if (action?.kind === 'start_plant') {
      const span = plant ? plant.tick - action.tick : 3.2 * this.rate;
      planting = { id: action.actor, progress: Math.min(1, (tick - action.tick) / span) };
    } else if (plant && !this.actions.some((e) => e.kind === 'start_plant' && e.tick < plant.tick)) {
      // Some recordings only include the completed plant.
      planting = { id: plant.actor_id, progress: 1 - (plant.tick - tick) / (3.2 * this.rate) };
    }
    return { areas, flights, bursts, firing, shotAges, flashes, bomb, planting, dropped, throws, scopes };
  }
}

const colors = {
  he: '#ff896e',
  flashbang: '#fff2ae',
  smoke: '#becfce',
  molotov: '#ff9a4d',
  fire: '#ff9a4d',
  decoy: '#a2d9aa',
  grenade: '#d1d3d6',
};
const icons = {
  he: 'hegrenade',
  flashbang: 'flashbang',
  smoke: 'smokegrenade',
  molotov: 'molotov',
  decoy: 'decoy',
};
function circle(ctx, x, y, r) {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, 2 * Math.PI);
}

// Draw spatial effects in world coordinates under the players. Flight markers
// stay a legible size; area footprints scale with the radar and its zoom.
export function drawUtility(
  ctx,
  effects,
  project,
  onFloor,
  pxPerUnit,
  getIcon,
) {
  if (!effects) return;
  ctx.save();
  for (const area of effects.areas) {
    const [cx, cy, cz] = area.center;
    if (area.kind === 'smoke') {
      if (!onFloor(cz)) continue;
      const [x, y] = project(cx, cy),
        r = Math.max(5, 144 * pxPerUnit);
      const fog = ctx.createRadialGradient(x, y, 0, x, y, r);
      fog.addColorStop(0, 'rgba(190,204,210,.73)');
      fog.addColorStop(0.63, 'rgba(170,186,194,.55)');
      fog.addColorStop(1, 'rgba(158,178,190,.12)');
      ctx.fillStyle = fog;
      ctx.strokeStyle = '#c2d4db88';
      ctx.lineWidth = 1;
      ctx.beginPath();
      circle(ctx, x, y, r);
      ctx.fill();
      ctx.stroke();
      const img = getIcon('smokegrenade');
      if (img) drawItemIcon(ctx, img, x - 5, y - 6, 10, 12);
    } else {
      // If this demo has no per-cell positions, mark the observed inferno origin.
      const points = (area.cells ?? [area.center]).filter((p) => onFloor(p[2]));
      const r = Math.max(3.5, 45 * pxPerUnit);
      ctx.beginPath();
      for (const [wx, wy] of points) {
        const [x, y] = project(wx, wy);
        circle(ctx, x, y, r);
      }
      ctx.fillStyle = 'rgba(245,109,43,.54)';
      ctx.fill();
      ctx.fillStyle = '#ffc074';
      ctx.beginPath();
      for (const [wx, wy] of points) {
        const [x, y] = project(wx, wy);
        circle(ctx, x, y, Math.max(1, pxPerUnit * 11));
      }
      ctx.fill();
    }
  }
  for (const flight of effects.flights) {
    let connected = false;
    const color = colors[flight.kind] ?? colors.grenade;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    for (const [, wx, wy, wz] of flight.trail) {
      if (!onFloor(wz)) {
        connected = false;
        continue;
      }
      const [x, y] = project(wx, wy);
      if (connected) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      connected = true;
    }
    ctx.stroke();
    const [, wx, wy, wz] = flight.head;
    if (!onFloor(wz)) continue;
    const [x, y] = project(wx, wy);
    ctx.beginPath();
    circle(ctx, x, y, 8);
    ctx.fillStyle = '#182127';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.stroke();
    const img = icons[flight.kind] && getIcon(icons[flight.kind]);
    if (img) drawItemIcon(ctx, img, x - 5, y - 5.5, 10, 11);
    else {
      ctx.fillStyle = color;
      ctx.beginPath();
      circle(ctx, x, y, 2.5);
      ctx.fill();
    }
  }
  for (const burst of effects.bursts) {
    const [wx, wy, wz] = burst.at;
    if (!onFloor(wz)) continue;
    const [x, y] = project(wx, wy),
      color = colors[burst.kind] ?? colors.grenade;
    const r = (0.25 + burst.progress) * Math.max(15, 145 * pxPerUnit);
    ctx.globalAlpha = 1 - burst.progress;
    ctx.strokeStyle = color;
    ctx.fillStyle = color + '38';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    circle(ctx, x, y, r);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    circle(ctx, x, y, r * 0.48);
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}
