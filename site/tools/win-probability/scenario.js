import { snapshotFeatures, predictRoundWin } from '../../win-probability.js';
import { equipmentValue } from './loadout.js';

export const phaseSeconds = { live: 115, planted: 40 };

export function estimateScenario(model, scenario) {
  const { map, phase, seconds, site, players, defuser, defuseLeft } = scenario;
  const ctAlive = players.some((p) => p.hp > 0 && p.side === 3);
  const tAlive = players.some((p) => p.hp > 0 && p.side === 2);
  if (!ctAlive && !tAlive) throw Error('Keep at least one player alive.');
  if (!ctAlive) return { ct: 0, note: 'Round decided · No surviving CTs.' };
  const planted = phase === 'planted';
  if (!planted && !tAlive)
    return { ct: 1, note: 'Round decided · No surviving Ts.' };

  const defender = planted ? players[defuser] : null;
  const active = defender?.side === 3 && defender.hp > 0;
  const snapshots = players.map((p, i) => ({
    ...p,
    equipmentValue: equipmentValue(p),
    flags: (p.side === 3 && p.kit ? 2 : 0) | (active && i === defuser ? 8 : 0),
  }));
  const clock = {
    fuse: phaseSeconds.planted,
    length: active ? (defender.kit ? 5 : 10) : null,
    margin: active ? seconds - defuseLeft : null,
  };
  const features = snapshotFeatures(
    map,
    snapshots,
    phaseSeconds[phase] - seconds,
    0,
    planted ? { tick: 0, site } : null,
    1,
    planted ? { clocks: [[0, clock]] } : null,
  );
  return { ct: predictRoundWin(model, features, planted), note: '' };
}
