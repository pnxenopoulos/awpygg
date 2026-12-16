import { clamp, radians } from './scene.js';
import { livePlayer } from './players.js';

const directions = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const fadeTime = .1;

// Read the short transition window once for the whole team. This keeps
// scrubbing and playback at different speeds on the same pose.
export function motionHistory(timeline) {
  const history = [];
  if (!timeline || timeline.index <= timeline.lo) return { elapsed: 0, history };
  const { frames, index, lo, rate } = timeline;
  const step = (i) => (frames.ticks[i] - frames.ticks[i - 1]) / rate;
  for (let i = index - 1; i > lo && frames.ticks[index] - frames.ticks[i] < rate * fadeTime; i--)
    history.push({ elapsed: step(i), players: frames.read(i - 1) });
  return { elapsed: step(index), history };
}

// Replay rows don't contain an animation graph. Reconstruct the locomotion
// state from adjacent demo ticks, never from the last frame the GPU rendered.
export function motion(p, previous, elapsed) {
  const stance = /knife|bayonet/.test(p.weapon) ? 'knife'
    : p.weapon && p.weapon === p.secondary ? 'pistol' : 'rifle';
  const idle = stance + (p.crouched ? '/idle_crouch' : '/idle');
  if (p.flags & 8) return stance + (p.crouched ? '/defuse_crouch' : '/defuse');
  if (p.airborne) return stance + (p.crouched ? '/inair_crouch_stand' : '/inair_stand');
  if (!previous || !livePlayer(previous) || previous.side !== p.side || !(elapsed > 0 && elapsed < .25))
    return idle;
  const x = p.x - previous.x, y = p.y - previous.y;
  const speed = Math.hypot(x, y) / elapsed;
  if (speed < 4 || speed > 600) return idle;
  const gait = p.crouched ? 'crouch' : p.walking || speed < 125 ? 'walk' : 'run';
  // Source yaw is counterclockwise. The clip compass starts at forward
  // and advances clockwise, independently of the view direction.
  const sector = Math.round((p.yaw * radians - Math.atan2(y, x)) * 4 / Math.PI);
  return stance + '/' + gait + '_' + directions[sector & 7];
}

// Column-major affine transforms. System.Numerics row matrices arrive in
// exactly this memory order, including translation at elements 12..14.
function multiply(out, at, a, i, b, j) {
  for (let c = 0; c < 16; c += 4) {
    const x = b[j + c], y = b[j + c + 1], z = b[j + c + 2];
    for (let r = 0; r < 3; r++)
      out[at + c + r] = a[i + r] * x + a[i + r + 4] * y + a[i + r + 8] * z + (c === 12 ? a[i + r + 12] : 0);
    out[at + c + 3] = c === 12 ? 1 : 0;
  }
}

// Interpolate parent-space rotations along the shorter quaternion arc.
// Blending world-space matrices directly would shrink rotating limbs.
function blend(out, at, data, a, b, t) {
  const u = 1 - t;
  let dot = 0;
  for (let i = 4; i < 8; i++) dot += data[a + i] * data[b + i];
  const v = dot < 0 ? -t : t;
  for (let i = 0; i < 8; i++) out[at + i] = data[a + i] * u + data[b + i] * (i < 4 ? t : v);
}

// Source additive clips store local translation/scale deltas and a rotation
// relative to the current pose. Compose before traversing the hierarchy.
function overlay(samples) {
  for (let i = 0; i < 4; i++) samples[i] += samples[i + 8];
  const x = samples[4], y = samples[5], z = samples[6], w = samples[7];
  const a = samples[12], b = samples[13], c = samples[14], d = samples[15];
  samples[4] = w * a + x * d + y * c - z * b;
  samples[5] = w * b + y * d + z * a - x * c;
  samples[6] = w * c + z * d + x * b - y * a;
  samples[7] = w * d - x * a - y * b - z * c;
}

function matrix(out, data, i) {
  const scale = data[i + 3];
  const x = data[i + 4], y = data[i + 5], z = data[i + 6], w = data[i + 7];
  const k = 2 * scale / (x * x + y * y + z * z + w * w);
  out[0] = scale - k * (y * y + z * z);
  out[1] = k * (x * y + w * z);
  out[2] = k * (x * z - w * y);
  out[4] = k * (x * y - w * z);
  out[5] = scale - k * (x * x + z * z);
  out[6] = k * (y * z + w * x);
  out[8] = k * (x * z + w * y);
  out[9] = k * (y * z - w * x);
  out[10] = scale - k * (x * x + y * y);
  for (let r = 0; r < 3; r++) out[12 + r] = data[i + r];
  out[15] = 1;
}

// The installed models use package folder names. The replay uses inventory names.
export function itemName({ weapon, side }) {
  if (weapon === 'knife' || weapon === 'knife_t') return side === 2 ? 'knife_default_t' : 'knife_default_ct';
  return ({
    glock: 'glock18', m4a1: 'm4a4', incgrenade: 'incendiary', bayonet: 'knife_bayonet',
    knife_m9_bayonet: 'knife_m9', knife_widowmaker: 'knife_talon', knife_gypsy_jackknife: 'knife_navaja',
    knife_survival_bowie: 'knife_bowie',
  })[weapon] ?? weapon;
}

export function viewAction(item, p, time, timeline) {
  const { frames, index, lo, rate, effects } = timeline ?? {};
  const action = p.reloading ? item.reload : item.draw;
  const start = action && frames ? frames.actionStart(index, lo, p, rate * action.duration) : -Infinity;
  const age = frames ? (frames.ticks[index] - start) / rate : Infinity;
  const shot = effects?.shotAges.get(p.id) ?? Infinity;
  if (item.plant && effects?.planting?.id === p.id)
    return { clip: item.plant, phase: effects.planting.progress };
  const until = effects?.throws?.get(p.id);
  if (item.toss && until != null)
    return { clip: item.toss, phase: clamp((.38 - until) / item.toss.duration, 0, 1) };
  if (p.reloading && action) return { clip: action, phase: Math.min(1, age / action.duration) };
  if (item.fire && shot <= age && shot < item.fire.duration)
    return { clip: item.fire, phase: shot / item.fire.duration, shot };
  if (action && age < action.duration) return { clip: action, phase: age / action.duration };
  return { clip: item.idle, phase: item.idle.duration ? (time / item.idle.duration) % 1 : 0 };
}

export class Animator {
  local = new Float32Array(16);
  origin = new Float32Array(16);
  samples = new Float32Array(16);

  constructor(data, poses) {
    this.poses = poses;
    this.clips = data.clips;
    this.stride = data.trackCount * 8;
    this.joints = Math.max(...data.models.map((m) => m.parents.length));
    this.world = new Float32Array(this.joints * 16);
  }

  sample(key, time, id) {
    const clip = this.clips[key];
    // Stable per-player offsets keep a team from walking in lockstep.
    const phase = time / clip.duration + (Number(String(id).slice(-4)) || 0) * .618034;
    return this.at(clip, phase - Math.floor(phase));
  }

  at(clip, phase) {
    const frame = phase * (clip.frames - 1);
    const start = clip.start + Math.floor(frame) * this.stride;
    const next = clip.start + Math.ceil(frame) * this.stride;
    return { start, next, t: frame % 1 };
  }

  pose(out, offset, rig, p, previous, elapsed, time, history = [], effects) {
    const { local, world, origin, poses, samples } = this;
    const key = motion(p, previous, elapsed);
    const suffix = p.crouched ? '_crouch' : '';
    const planting = p.weapon === 'c4' && effects?.planting?.id === p.id;
    this.tilt = planting ? 0 : clamp((p.pitch || 0) * .62, -36, 40) * radians;
    const current = planting
      ? this.at(this.clips['c4/plant' + suffix], effects.planting.progress)
      : this.sample(key, time, p.id);
    let layer, hold;
    if (!planting && !(p.flags & 8)) {
      const shot = effects?.shotAges.get(p.id);
      const fire = this.clips[key.split('/')[0] + '/fire'];
      if (p.weapon === 'c4') hold = this.at(this.clips['c4/hold' + suffix], 0);
      else if (/grenade|flashbang|molotov|incendiary|decoy/.test(p.weapon))
        hold = this.at(this.clips['grenade/hold' + suffix], 0);
      else if (fire && shot < fire.duration) layer = this.at(fire, shot / fire.duration);
    }
    let from, age = elapsed;
    for (const older of history) {
      if (planting || !previous || !livePlayer(previous) || previous.side !== p.side) break;
      const last = older.players.find((q) => q.id === p.id);
      const action = motion(previous, last, older.elapsed);
      if (key !== action) {
        from = this.sample(action, time, p.id);
        break;
      }
      age += older.elapsed;
      previous = last;
    }
    const yaw = p.yaw * radians;
    origin[0] = origin[5] = Math.cos(yaw);
    origin[1] = Math.sin(yaw);
    origin[4] = -origin[1];
    origin[10] = 1;
    origin[12] = p.x;
    origin[13] = p.y;
    origin[14] = p.z;
    for (let i = 0; i < rig.parents.length; i++) {
      const track = rig.track[i] * 8, j = i * 16;
      // Accessory bones follow their animated parent in their bind pose.
      if (track < 0) matrix(local, rig.rest, i * 8);
      else {
        const fixed = hold && rig.upper[i];
        const clip = fixed ? hold : current;
        blend(samples, 0, poses, clip.start + track, clip.next + track, clip.t);
        if (from && !fixed) {
          blend(samples, 8, poses, from.start + track, from.next + track, from.t);
          blend(samples, 0, samples, 8, 0, clamp(age / fadeTime, 0, 1));
        }
        if (layer) {
          blend(samples, 8, poses, layer.start + track, layer.next + track, layer.t);
          overlay(samples);
        }
        matrix(local, samples, 0);
      }
      const parent = rig.parents[i];
      if (parent < 0) world.set(local, j);
      else multiply(world, j, world, parent * 16, local, 0);
      // Tilt the upper body around its own pivot without rotating the feet.
      if (i === rig.spine && this.tilt) {
        const tilt = this.tilt;
        const c = Math.cos(tilt), s = Math.sin(tilt);
        for (let k = j; k < j + 12; k += 4) {
          const x = world[k], z = world[k + 2];
          world[k] = c * x + s * z;
          world[k + 2] = c * z - s * x;
        }
      }
      multiply(local, 0, world, j, rig.inverse, j);
      multiply(out, offset + j, origin, 0, local, 0);
    }
  }

  // Unmapped accessory tracks follow the nearest mapped ancestor's
  // skinning matrix, keeping their bind-space offset intact.
  view(out, at, rig, item, action, time, moving) {
    const { clip, phase } = action;
    const { poses, local, samples } = this;
    const frame = phase * (clip.frames - 1);
    const step = clip.count * 8;
    const a = clip.start + Math.floor(frame) * step;
    const b = clip.start + Math.ceil(frame) * step;
    const sway = moving ? .28 : .045;
    const y = -1.3 + sway * Math.cos(time * (moving ? 9 : 2));
    const z = -1.15 + sway * Math.sin(time * (moving ? 18 : 2));
    function sample(track) {
      blend(samples, 0, poses, a + 8 * track, b + 8 * track, frame % 1);
      matrix(local, samples, 0);
      local[13] += y;
      local[14] += z;
    }
    function skin(offset, model, tracks) {
      for (let i = 0; i < tracks.length; i++) {
        const start = offset + 16 * i;
        if (tracks[i] < 0) {
          const parent = offset + 16 * model.parents[i];
          out.copyWithin(start, parent, parent + 16);
        } else {
          sample(tracks[i]);
          multiply(out, start, local, 0, model.inverse, i * 16);
        }
      }
    }
    skin(at, rig, rig.viewTrack);
    skin(at + this.joints * 16, item, clip.track);
    sample(clip.tip);
    return [local[12], local[13], local[14]];
  }

  // The world clip holds the prop at a sibling of the spine. Apply the
  // same upper-body rotation around the spine pivot before attaching it.
  held(out, at, rig, item) {
    const { local, world, origin } = this;
    const j = rig.socket * 16, pivot = rig.spine * 16;
    const c = Math.cos(this.tilt), s = Math.sin(this.tilt);
    for (let k = j; k < j + 16; k += 4) {
      const dx = k === j + 12 ? world[pivot + 12] : 0;
      const dz = k === j + 12 ? world[pivot + 14] : 0;
      const x = world[k] - dx, z = world[k + 2] - dz;
      world[k] = dx + c * x + s * z;
      world[k + 2] = dz + c * z - s * x;
    }
    multiply(local, 0, origin, 0, world, j);
    multiply(out, at, local, 0, item.inverse, 0);
    for (let i = 1; i < item.parents.length; i++) out.copyWithin(at + 16 * i, at, at + 16);
    const { start, tip, track } = item.idle;
    const length = Math.hypot(...[0, 1, 2].map((axis) =>
      this.poses[start + tip * 8 + axis] - this.poses[start + track[0] * 8 + axis]));
    return [0, 1, 2].map((i) => local[12 + i] + length * local[i]);
  }
}
