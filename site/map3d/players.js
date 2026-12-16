import { radians } from './scene.js';

export function livePlayer(p) {
  return p.hp > 0 && [p.x, p.y, p.z].every((x) => Number.isFinite(x) && x !== -2147483648);
}

// Simple articulated figures built from tapered eight-sided segments. The
// phase comes from demo time, so seeking back produces the same pose.
const ring = Array.from({ length: 8 }, (_, i) =>
  [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)]);
// Upper bound on the pairs of rings in the torso, head and four limbs.
const floatsPerPlayer = 48 * ring.length * 2 * 3 * 4;

export class Figures {
  data = new Float32Array(0);

  build(players, previous, time, pov, cut) {
    if (players.length * floatsPerPlayer > this.data.length)
      this.data = new Float32Array(players.length * floatsPerPlayer);
    const data = this.data;
    let cursor = 0;
    for (const p of players) {
      if (!livePlayer(p) || p.id === pov || p.z > cut) continue;
      const yaw = p.yaw * radians, cos = Math.cos(yaw), sin = Math.sin(yaw);
      // Each ring has a local center and two radii. The fractional part of
      // the team attribute darkens the boots, trousers and collar.
      const vertex = (point, i, tone) => {
        const x = point[0] + ring[i][0] * point[3], y = point[1] + ring[i][1] * point[4];
        data[cursor++] = p.x + cos * x - sin * y;
        data[cursor++] = p.y + sin * x + cos * y;
        data[cursor++] = p.z + point[2];
        data[cursor++] = p.side + tone;
      };
      const shape = (tone, ...rings) => {
        for (let k = 1; k < rings.length; k++) {
          const a = rings[k - 1], b = rings[k];
          for (let i = 0; i < ring.length; i++) {
            const j = (i + 1) % ring.length;
            vertex(a, i, tone); vertex(a, j, tone); vertex(b, j, tone);
            vertex(b, j, tone); vertex(b, i, tone); vertex(a, i, tone);
          }
        }
      };
      const last = previous.find((q) => q.id === p.id);
      const stride = last && Math.hypot(p.x - last.x, p.y - last.y) > .2
        ? Math.sin(time * 14) * (p.crouched ? 5 : 11) : 0;
      const hip = p.crouched ? 17 : 35;
      const shoulder = hip + 19;
      const lean = p.crouched ? 7 : 3;
      shape(.08, [0, 0, hip - 5, 0, 0], [0, 0, hip - 2, 7, 9],
        [0, 0, hip + 4, 6, 8], [lean - 1, 0, shoulder - 8, 8, 11],
        [lean, 0, shoulder, 7, 11], [lean, 0, shoulder + 3, 5, 7],
        [lean, 0, shoulder + 4, 0, 0]);
      const head = lean + 2;
      shape(.26, [lean, 0, shoulder + 1, 4, 4], [head, 0, shoulder + 7, 4, 4]);
      shape(0, [head, 0, shoulder + 4, 0, 0], [head + 1, 0, shoulder + 5, 4, 4],
        [head + 1, 0, shoulder + 10, 5.5, 5], [head, 0, shoulder + 12, 6, 5.5],
        [head, 0, shoulder + 16, 4, 4], [head, 0, shoulder + 17, 0, 0]);
      for (const side of [-1, 1]) {
        const step = side * stride;
        const y = side * 6, foot = Math.max(0, step * .4);
        shape(.42, [step + 2, y, foot, 0, 0], [step + 2, y, foot, 6, 3.5],
          [step + 2, y, foot + 3, 6, 3.5], [step, y, foot + 6, 3, 3]);
        const knee = step / 2 + (p.crouched ? 13 : 3);
        shape(.23, [step, y, foot + 4, 3, 3], [knee, y, hip / 2 + 2, 4, 4],
          [knee * .8, y, hip / 2 + 5, 4.5, 4.5], [0, side * 5, hip, 5.5, 5],
          [0, side * 5, hip + 3, 0, 0]);
        const elbow = lean + 2 - step / 2, wrist = elbow + 10;
        shape(.13, [elbow, side * 12, shoulder - 14, 0, 0],
          [elbow, side * 12, shoulder - 12, 3.5, 3.5],
          [lean, side * 10, shoulder - 2, 4.5, 4], [lean, side * 10, shoulder + 2, 0, 0]);
        shape(.19, [elbow, side * 12, shoulder - 14, 2.5, 2.5],
          [elbow + 4, side * 11, shoulder - 10, 4, 3], [wrist, side * 8, shoulder - 6, 3, 2.5],
          [wrist + 1, side * 8, shoulder - 3, 0, 0]);
      }
    }
    return data.subarray(0, cursor);
  }
}
