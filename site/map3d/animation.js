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
    const frame = (phase - Math.floor(phase)) * (clip.frames - 1);
    const start = clip.start + Math.floor(frame) * this.stride;
    return { start, next: clip.frames > 1 ? start + this.stride : start, t: frame - Math.floor(frame) };
  }

  pose(out, offset, rig, p, previous, elapsed, time, history = []) {
    const { local, world, origin, poses, samples } = this;
    const key = motion(p, previous, elapsed);
    const current = this.sample(key, time, p.id);
    let from, age = elapsed;
    for (const older of history) {
      if (!previous || !livePlayer(previous) || previous.side !== p.side) break;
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
        blend(samples, 0, poses, current.start + track, current.next + track, current.t);
        if (from) {
          blend(samples, 8, poses, from.start + track, from.next + track, from.t);
          blend(samples, 0, samples, 8, 0, clamp(age / fadeTime, 0, 1));
        }
        matrix(local, samples, 0);
      }
      const parent = rig.parents[i];
      if (parent < 0) world.set(local, j);
      else multiply(world, j, world, parent * 16, local, 0);
      // Tilt the upper body around its own pivot without rotating the feet.
      if (i === rig.spine && p.pitch) {
        const tilt = clamp(p.pitch * .62, -36, 40) * radians;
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
}
