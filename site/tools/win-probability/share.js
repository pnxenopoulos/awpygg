import { grenadeKinds } from '../../equipment.js';
import { primaryPrices, secondaryPrices } from './loadout.js';
import { phaseSeconds } from './scenario.js';

// A versioned fragment stays client-side. Use weapon names so changes in
// loadout popularity can't reinterpret an existing link.
export function encodeScenario({
  map,
  phase,
  clocks,
  site,
  defuser,
  defuseLeft,
  players,
}) {
  const rows = players.map((p) => [
    p.hp,
    p.armor,
    Number(p.helmet),
    Number(p.kit),
    p.primary,
    p.secondary,
    p.grenades.join(''),
  ]);
  return (
    'v1.' +
    btoa(
      JSON.stringify([
        map,
        phase,
        clocks.live,
        clocks.planted,
        site,
        defuser,
        defuser == null ? null : defuseLeft,
        rows,
      ]),
    )
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  );
}

function check(ok) {
  if (!ok) throw Error('Invalid scenario');
}

const integer = (n, low, high) => Number.isInteger(n) && n >= low && n <= high;

export function decodeScenario(fragment, supportedMaps) {
  check(fragment.length <= 2048 && /^v1\.[\w-]+$/.test(fragment));
  const raw = JSON.parse(
    atob(fragment.slice(3).replaceAll('-', '+').replaceAll('_', '/')),
  );
  check(Array.isArray(raw) && raw.length === 8);
  const [map, phase, live, planted, site, defuser, defuseLeft, rows] = raw;
  check(
    supportedMaps.includes(map) && (phase === 'live' || phase === 'planted'),
  );
  check(
    integer(live, 1, phaseSeconds.live) &&
      integer(planted, 1, phaseSeconds.planted),
  );
  check(
    (site === 'A' || site === 'B') && Array.isArray(rows) && rows.length === 10,
  );
  const players = rows.map((row, i) => {
    check(Array.isArray(row) && row.length === 7);
    const [hp, armor, helmet, kit, primary, secondary, counts] = row;
    const side = i < 5 ? 3 : 2;
    check(integer(hp, 0, 100) && integer(armor, 0, 100));
    check(integer(helmet, 0, 1) && integer(kit, 0, side === 3 ? 1 : 0));
    check(
      typeof primary === 'string' &&
        (!primary || Object.hasOwn(primaryPrices, primary)),
    );
    check(
      typeof secondary === 'string' &&
        (!secondary || Object.hasOwn(secondaryPrices, secondary)),
    );
    check(
      typeof counts === 'string' &&
        counts.length === grenadeKinds.length &&
        /^[012]+$/.test(counts),
    );
    const grenades = Array.from(counts, Number);
    check(grenades.every((n, j) => n < 2 || grenadeKinds[j] === 'flashbang'));
    check(grenades.reduce((sum, n) => sum + n, 0) <= 4);
    return {
      side,
      hp,
      armor,
      helmet: !!helmet,
      kit: !!kit,
      primary,
      secondary,
      grenades,
    };
  });
  check(players.some((p) => p.hp > 0));
  if (defuser === null) {
    check(defuseLeft === null);
  } else {
    check(
      phase === 'planted' && integer(defuser, 0, 4) && players[defuser].hp > 0,
    );
    const duration = players[defuser].kit ? 5 : 10;
    check(Number.isFinite(defuseLeft) && Number.isInteger(defuseLeft * 10));
    check(
      defuseLeft >=
        Math.max(0.1, duration - (phaseSeconds.planted - planted)) &&
        defuseLeft <= duration,
    );
  }
  return {
    map,
    phase,
    clocks: { live, planted },
    site,
    defuser,
    defuseLeft,
    players,
  };
}
