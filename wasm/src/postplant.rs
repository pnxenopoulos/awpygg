//! Causal post-plant inputs shared by the replay viewer and the training exporter.
use awpy::datasets::BombEvent;
use awpy::nav::{Nav, PathWeight};
use awpy::{Parser, PlayerState, Round};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

type Point = [f32; 3];

#[derive(Clone, Copy, PartialEq, Serialize)]
pub struct Clock {
    fuse: f32,
    length: Option<f32>,
    margin: Option<f32>,
}

#[derive(Default, Serialize)]
pub struct Movement {
    nearest_closing_speed: Option<f64>,
    best_defuse_eta: Option<f64>,
    best_ct_closing_speed: Option<f64>,
    routed: Option<bool>,
}

#[derive(Default, Serialize)]
pub struct PlantState {
    clocks: Vec<(i32, Option<Clock>)>,
    movement: Vec<(i32, Movement)>,
}

fn clock(ctx: &awpy::Context) -> Option<Clock> {
    let ser = ctx.serializers().get("CPlantedC4")?;
    let key = |name| ser.resolve_field_key(name);
    let e = ctx.entities().iter().map(|(_, e)| e).find(|e| {
        e.active && e.class_name.as_ref() == "CPlantedC4" && e.get_bool(key("m_bBombTicking"))
    })?;
    let number = |name| {
        let k = key(name);
        e.field_value(k)?;
        Some(e.get_f32(k)).filter(|n| n.is_finite() && *n > 0.0)
    };
    let fuse = number("m_flTimerLength")?;
    let active = e.get_bool(key("m_bBeingDefused"));
    let length = active.then(|| number("m_flDefuseLength")).flatten();
    let margin = if active {
        number("m_flC4Blow")
            .zip(number("m_flDefuseCountDown"))
            .map(|(a, b)| a - b)
    } else {
        None
    };
    Some(Clock {
        fuse,
        length,
        margin,
    })
}

fn distance(a: Point, b: Point) -> f64 {
    a.into_iter()
        .zip(b)
        .map(|(x, y)| (f64::from(x) - f64::from(y)).powi(2))
        .sum::<f64>()
        .sqrt()
}

fn area(nav: &Nav, p: Point) -> Option<u32> {
    let id = nav.find_area(p)?;
    ((p[2] - nav.area(id)?.centroid()[2]).abs() <= 64.0).then_some(id)
}

/// Approximate walking distance via connected area centers. Cache the middle
/// section of each directed route, retaining exact player and bomb endpoints.
fn route(
    nav: &Nav,
    cache: &mut HashMap<(u32, u32), Option<f64>>,
    pos: Point,
    bomb: Point,
    end: u32,
) -> Option<f64> {
    let start = area(nav, pos)?;
    if start == end {
        return Some(distance(pos, bomb));
    }
    let middle = (*cache.entry((start, end)).or_insert_with(|| {
        let path = nav.find_path(start, end, PathWeight::Distance);
        if path.is_empty() {
            return None;
        }
        Some(
            path.windows(2)
                .map(|ids| {
                    distance(
                        nav.area(ids[0]).unwrap().centroid(),
                        nav.area(ids[1]).unwrap().centroid(),
                    )
                })
                .sum(),
        )
    }))?;
    Some(
        distance(pos, nav.area(start)?.centroid())
            + middle
            + distance(nav.area(end)?.centroid(), bomb),
    )
}

/// End live play at the first observed resolution, including demos whose game-rules update lags.
pub fn live_rounds(
    parser: &Parser,
    rounds: &[Round],
    bombs: &[BombEvent],
) -> Result<Vec<Round>, String> {
    let blasts = parser
        .event_ticks(&HashSet::from(["bomb_exploded"]))
        .map_err(|e| e.to_string())?;
    Ok(bound_rounds(rounds, bombs, &blasts))
}

pub(crate) fn bound_rounds(
    rounds: &[Round],
    bombs: &[BombEvent],
    blasts: &HashSet<i32>,
) -> Vec<Round> {
    let mut rounds = rounds.to_vec();
    for round in &mut rounds {
        let start = round
            .freeze_end_tick
            .or(round.start_tick)
            .unwrap_or(round.end_tick);
        let in_round = |tick: &i32| (start..=round.end_tick).contains(tick);
        let outcome = match round.reason {
            7 => bombs
                .iter()
                .filter(|b| b.event == "defuse")
                .map(|b| b.tick)
                .filter(in_round)
                .min(),
            1 => blasts.iter().copied().filter(in_round).min(),
            _ => None,
        };
        if let Some(tick) = outcome {
            round.end_tick = tick;
        }
    }
    rounds
}

pub fn collect(
    parser: &Parser,
    rounds: &[Round],
    bombs: &[BombEvent],
    nav_bytes: &[u8],
) -> Result<BTreeMap<i32, PlantState>, String> {
    // The standalone training exporter doesn't decode replay frames or effects.
    let mut observations = Observations::new(rounds, bombs);
    if observations.windows.is_empty() {
        return Ok(BTreeMap::new());
    }
    parser
        .run_to_end_filtered(&HashSet::from(["CPlantedC4"]), |ctx| {
            observations.observe(ctx)
        })
        .map_err(|e| e.to_string())?;
    let mut ticks = HashSet::new();
    observations.sample_ticks(parser.tickrate(), &mut ticks);
    let states = parser
        .snapshots_query(None, &ticks, 0, rounds.last().unwrap().end_tick)
        .map_err(|e| e.to_string())?;
    observations.finish(parser.tickrate(), &states, nav_bytes)
}

#[derive(Default)]
pub(crate) struct Observations {
    windows: Vec<(i32, i32, Option<Point>)>,
    index: usize,
    clocks: BTreeMap<i32, Vec<(i32, Option<Clock>)>>,
    pub blasts: HashSet<i32>,
}

fn stride(rate: f32) -> usize {
    (rate / 2.0).round().max(1.0) as usize
}

impl Observations {
    pub fn new(rounds: &[Round], bombs: &[BombEvent]) -> Self {
        let mut plan = Self::default();
        for r in rounds {
            let Some(start) = r.freeze_end_tick else {
                continue;
            };
            let Some(b) = bombs
                .iter()
                .find(|b| b.event == "finish_plant" && (start..r.end_tick).contains(&b.tick))
            else {
                continue;
            };
            let pos = b.x.zip(b.y).zip(b.z).map(|((x, y), z)| [x, y, z]);
            plan.windows.push((b.tick, r.end_tick, pos));
        }
        plan
    }

    pub fn observe(&mut self, ctx: &awpy::Context) {
        let t = ctx.tick();
        while self.index < self.windows.len() && t >= self.windows[self.index].1 {
            self.index += 1;
        }
        let Some(&(start, _, _)) = self.windows.get(self.index) else {
            return;
        };
        if t < start {
            return;
        }
        let clocks = self.clocks.entry(start).or_default();
        let current = clock(ctx);
        if clocks.last().is_none_or(|(_, v)| *v != current) {
            clocks.push((t, current));
        }
    }

    // The observed round resolution can precede the game-rules update.
    pub fn trim(&mut self, rounds: &[Round], bombs: &[BombEvent]) {
        self.windows = Self::new(rounds, bombs).windows;
    }

    pub fn sample_ticks(&self, rate: f32, ticks: &mut HashSet<i32>) {
        for &(start, end, _) in &self.windows {
            ticks.extend((start..end).step_by(stride(rate)));
        }
    }

    pub fn finish(
        mut self,
        rate: f32,
        states: &[PlayerState],
        nav_bytes: &[u8],
    ) -> Result<BTreeMap<i32, PlantState>, String> {
        let mut output = BTreeMap::new();
        if self.windows.is_empty() {
            return Ok(output);
        }
        let step = stride(rate);
        let nav = if nav_bytes.is_empty() {
            None
        } else {
            Some(Nav::from_bytes(nav_bytes).map_err(|e| e.to_string())?)
        };
        let mut by_tick = HashMap::<_, Vec<_>>::new();
        for p in states {
            if p.health > 0 && p.side == Some("counter-terrorist") {
                by_tick.entry(p.tick).or_default().push(p);
            }
        }
        let mut routes = HashMap::new();
        for (start, end, bomb) in self.windows {
            let mut clocks = self.clocks.remove(&start).unwrap_or_default();
            clocks.retain(|(tick, _)| *tick < end);
            let state = output.entry(start).or_insert_with(|| PlantState {
                clocks,
                movement: Vec::new(),
            });
            let Some(bomb) = bomb else { continue };
            let bomb_area = nav.as_ref().and_then(|n| area(n, bomb));
            let mut history = HashMap::new();
            for t in (start..end).step_by(step) {
                let mut m = Movement::default();
                let mut nearest = f64::INFINITY;
                for p in by_tick.get(&t).into_iter().flatten() {
                    let (Some(x), Some(y), Some(z)) = (p.x, p.y, p.z) else {
                        continue;
                    };
                    let pos = [x, y, z];
                    if !pos.iter().all(|v| v.is_finite()) {
                        continue;
                    }
                    let direct = distance(pos, bomb);
                    let lag = 4 * step as i32;
                    let closing = p.steamid.filter(|id| *id != 0).and_then(|id| {
                        history.insert((t, id), direct);
                        history
                            .get(&(t - lag, id))
                            .map(|old| (old - direct) * f64::from(rate) / f64::from(lag))
                    });
                    if direct < nearest {
                        nearest = direct;
                        m.nearest_closing_speed = closing;
                    }
                    let travel = nav
                        .as_ref()
                        .zip(bomb_area)
                        .and_then(|(n, id)| route(n, &mut routes, pos, bomb, id));
                    {
                        let eta = (travel.unwrap_or(direct) - 64.0).max(0.0) / 250.0
                            + if p.has_defuser { 5.0 } else { 10.0 };
                        if m.best_defuse_eta.is_none_or(|best| eta < best) {
                            m.best_defuse_eta = Some(eta);
                            m.best_ct_closing_speed = closing;
                            m.routed = Some(travel.is_some());
                        }
                    }
                }
                state.movement.push((t, m));
            }
        }
        Ok(output)
    }
}
