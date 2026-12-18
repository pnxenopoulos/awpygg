use awpy::datasets::{EventDatasets, TRADE_SECONDS, trade_flags};
use awpy::{Round, stats::player_stats_at_tickrate};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Attack {
    attacker: String,
    victim: String,
    side: u8,
    position: Option<[f32; 3]>,
    utility_only: bool,
}

pub fn attack_ticks(events: &EventDatasets) -> BTreeMap<i32, Vec<Attack>> {
    let mut ticks = BTreeMap::<i32, Vec<Attack>>::new();
    let mut record = |tick,
                      attacker: Option<u64>,
                      victim: Option<u64>,
                      a_side,
                      v_side,
                      [x, y, z]: [Option<f32>; 3],
                      utility_only| {
        let side = match (a_side, v_side) {
            (Some("terrorist"), Some("counter-terrorist")) => 2,
            (Some("counter-terrorist"), Some("terrorist")) => 3,
            _ => return,
        };
        if let (Some(a), Some(v)) = (attacker, victim)
            && a != 0
            && v != 0
            && a != v
        {
            ticks.entry(tick).or_default().push(Attack {
                attacker: a.to_string(),
                victim: v.to_string(),
                side,
                position: match (x, y, z) {
                    (Some(x), Some(y), Some(z)) => Some([x, y, z]),
                    _ => None,
                },
                utility_only,
            });
        }
    };
    for d in &events.damages {
        let weapon = d.weapon.strip_prefix("weapon_").unwrap_or(&d.weapon);
        let utility = matches!(
            weapon.strip_suffix("_off").unwrap_or(weapon),
            "hegrenade"
                | "inferno"
                | "incgrenade"
                | "molotov"
                | "flashbang"
                | "smokegrenade"
                | "decoy"
        );
        record(
            d.tick,
            d.attacker_steamid,
            d.victim_steamid,
            d.attacker_side.as_deref(),
            d.victim_side.as_deref(),
            [d.victim_x, d.victim_y, d.victim_z],
            utility,
        );
    }
    for k in &events.kills {
        record(
            k.tick,
            k.attacker_steamid,
            k.victim_steamid,
            k.attacker_side.as_deref(),
            k.victim_side.as_deref(),
            [k.victim_x, k.victim_y, k.victim_z],
            false,
        );
    }
    ticks
}

#[derive(Default, Serialize)]
pub struct RoundPlayer {
    name: String,
    side: u8,
    kills: i32,
    headshot_kills: i32,
    deaths: i32,
    assists: i32,
    trades: i32,
    damage: i32,
    missed_kast: bool,
    first_kills: i32,
    first_deaths: i32,
    flash_assists: i32,
}

// Awpy emits its merged event datasets in recorded tick order. Give its stats
// implementation complete rounds, including post-round damage and kills, so
// openings, flash assists and damage caps have both teams' event context.
fn window<T>(events: &[T], start: i32, end: i32, tick: impl Fn(&T) -> i32) -> &[T] {
    let lo = events.partition_point(|e| tick(e) < start);
    let hi = events.partition_point(|e| tick(e) < end);
    &events[lo..hi.max(lo)]
}

pub fn by_round(
    events: &EventDatasets,
    rounds: &[Round],
    rate: f32,
) -> Vec<BTreeMap<u64, RoundPlayer>> {
    let trade_ticks = (TRADE_SECONDS * rate).round() as i32;
    rounds
        .iter()
        .enumerate()
        .map(|(index, round)| {
            let mut rows = BTreeMap::<u64, RoundPlayer>::new();
            if round.is_knife_round {
                return rows;
            }
            let start = round
                .freeze_end_tick
                .or(round.start_tick)
                .unwrap_or(round.end_tick);
            // Awpy credits post-round events until the next freeze, including
            // the final round's events between the decision and demo teardown.
            let end = rounds
                .get(index + 1)
                .map(|r| r.start_tick.or(r.freeze_end_tick).unwrap_or(r.end_tick))
                .or(round.official_end_tick.filter(|t| *t > round.end_tick))
                .unwrap_or(i32::MAX);
            let kills = window(&events.kills, start, end, |e| e.tick);
            let damage = window(&events.damages, start, end, |e| e.tick);
            let blinds = window(&events.blinds, start, end, |e| e.tick);
            let shots = window(&events.shots, start, end, |e| e.tick);

            // Event identities also cover players who join or leave between roster snapshots.
            let mut observe = |id: Option<u64>, side: &Option<String>, name: &Option<String>| {
                let Some(id) = id.filter(|id| *id != 0) else {
                    return;
                };
                let row = rows.entry(id).or_default();
                match side.as_deref() {
                    Some("terrorist") => row.side = 2,
                    Some("counter-terrorist") => row.side = 3,
                    _ => {}
                }
                if let Some(name) = name.as_ref().filter(|name| !name.is_empty())
                    && row.name.is_empty()
                {
                    row.name.clone_from(name);
                }
            };
            for e in kills {
                observe(e.attacker_steamid, &e.attacker_side, &e.attacker_name);
                observe(e.victim_steamid, &e.victim_side, &e.victim_name);
                observe(e.assister_steamid, &e.assister_side, &e.assister_name);
            }
            for e in damage {
                observe(e.attacker_steamid, &e.attacker_side, &e.attacker_name);
                observe(e.victim_steamid, &e.victim_side, &e.victim_name);
            }
            for e in blinds {
                observe(e.attacker_steamid, &e.attacker_side, &e.attacker_name);
                observe(e.victim_steamid, &e.victim_side, &e.victim_name);
            }
            for e in shots {
                observe(e.steamid, &e.side, &e.name);
            }
            for (kill, (is_trade, _)) in kills.iter().zip(trade_flags(kills, trade_ticks)) {
                if is_trade
                    && let Some(row) = kill.attacker_steamid.and_then(|id| rows.get_mut(&id))
                {
                    row.trades += 1;
                }
            }
            for p in player_stats_at_tickrate(
                kills,
                damage,
                blinds,
                shots,
                std::slice::from_ref(round),
                trade_ticks,
                true,
                rate,
            ) {
                if let Some(row) = rows.get_mut(&p.steamid) {
                    row.kills = p.kills;
                    row.headshot_kills = p.headshot_kills;
                    row.deaths = p.deaths;
                    row.assists = p.assists;
                    row.damage = p.adr as i32;
                    row.missed_kast = p.kast == 0.0;
                    row.first_kills = p.opening_kills;
                    row.first_deaths = p.opening_deaths;
                    row.flash_assists = p.flash_assists;
                }
            }
            rows
        })
        .collect()
}
