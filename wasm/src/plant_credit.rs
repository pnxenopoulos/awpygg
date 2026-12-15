// Awpy 3.5 plant support uses defender-to-bomb navigation distance and visible
// cover, sampled in the four seconds leading up to the plant.
use awpy::datasets::EventDatasets;
use awpy::geometry::{Mesh, VisibilityMesh};
use awpy::nav::{Nav, PathWeight};
use awpy::{PlayerState, Round, WeaponSlot};
use std::collections::{BTreeMap, HashSet};

type Point = [f32; 3];
type Weights = BTreeMap<u64, f64>;

fn point(x: Option<f32>, y: Option<f32>, z: Option<f32>) -> Option<Point> {
    let p = [x?, y?, z?];
    p.iter().all(|x| x.is_finite()).then_some(p)
}

fn distance(a: Point, b: Point) -> f64 {
    (0..3)
        .map(|i| (f64::from(a[i]) - f64::from(b[i])).powi(2))
        .sum::<f64>()
        .sqrt()
}

struct Site {
    nav: Nav,
    geometry: Option<VisibilityMesh>,
}

impl Site {
    fn area(&self, p: Point) -> Option<u32> {
        if let Some(id) = self.nav.find_area(p)
            && (p[2] - self.nav.area(id)?.centroid()[2]).abs() <= 64.0
        {
            return Some(id);
        }
        let geometry = self.geometry.as_ref()?;
        let mut near: Vec<_> = self
            .nav
            .areas
            .iter()
            .filter_map(|a| {
                let c = a.centroid();
                let d = distance(p, c);
                ((p[2] - c[2]).abs() <= 32.0 && d <= 64.0).then_some((d, a.area_id, c))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        near.into_iter()
            .find(|(_, _, c)| {
                geometry.is_visible([p[0], p[1], p[2] + 32.0], [c[0], c[1], c[2] + 32.0])
            })
            .map(|(_, id, _)| id)
    }

    fn weight(&self, p: Point, bomb: Point, bomb_area: u32) -> f64 {
        let direct = distance(p, bomb);
        if direct >= 1200.0 {
            return 0.0;
        }
        let Some(start) = self.area(p) else {
            return 0.0;
        };
        let route = self.nav.find_path(start, bomb_area, PathWeight::Distance);
        if route.is_empty() {
            return 0.0;
        }
        let mut length = direct;
        if route.len() > 1 {
            length = 0.0;
            let mut prev = p;
            for id in route {
                let c = self.nav.area(id).unwrap().centroid();
                length += distance(prev, c);
                prev = c;
            }
            length += distance(prev, bomb);
        }
        (1.0 - length / 1200.0).max(0.0)
    }
}

struct Plant<'a> {
    site: &'a Site,
    bomb: Point,
    area: u32,
    planter: u64,
    weights: Weights,
}

impl Plant<'_> {
    fn observe(&mut self, id: Option<u64>, weight: f64) {
        if let Some(id) = id
            && id != 0
            && id != self.planter
            && weight > 0.0
        {
            let w = self.weights.entry(id).or_default();
            *w = w.max(weight);
        }
    }

    fn cover(&mut self, sample: &[PlayerState], guns: &HashSet<&str>) {
        let Some(geometry) = self.site.geometry.as_ref() else {
            return;
        };
        let mut defenders = BTreeMap::new();
        let mut helpers = Vec::new();
        for p in sample {
            let (Some(id), Some(pos), Some(weapon)) =
                (p.steamid, point(p.x, p.y, p.z), p.active_weapon)
            else {
                continue;
            };
            if id == 0 || p.health <= 0 {
                continue;
            }
            let eye = [
                pos[0],
                pos[1],
                pos[2] + if p.is_crouched { 46.0 } else { 64.0 },
            ];
            if p.side == Some("counter-terrorist") {
                let weight = self.site.weight(pos, self.bomb, self.area);
                if weight > 0.0 {
                    defenders.insert(id, (eye, weight));
                }
            } else if p.side == Some("terrorist")
                && id != self.planter
                && !p.is_blinded
                && guns.contains(weapon)
            {
                helpers.push((id, eye, p.pitch, p.yaw));
            }
        }
        let threshold = 3.0_f64.to_radians().cos();
        for (id, eye, pitch, yaw) in helpers {
            let (pitch, yaw) = (f64::from(pitch).to_radians(), f64::from(yaw).to_radians());
            let dir = [
                pitch.cos() * yaw.cos(),
                pitch.cos() * yaw.sin(),
                -pitch.sin(),
            ];
            let mut visible = defenders.values().filter(|(target, _)| {
                let length = distance(eye, *target);
                let projection: f64 = (0..3)
                    .map(|i| dir[i] * (f64::from(target[i]) - f64::from(eye[i])))
                    .sum();
                length > 0.0
                    && projection >= threshold * length
                    && geometry.is_visible(eye, *target)
            });
            if let Some((_, weight)) = visible.next()
                && visible.next().is_none()
            {
                self.observe(Some(id), *weight);
            }
        }
    }
}

pub(crate) struct Sample {
    tick: i32,
    planter: u64,
    bomb: Point,
    start: i32,
    samples: Vec<i32>,
}

pub(crate) fn plan(
    events: &EventDatasets,
    rounds: &[Round],
    rate: f32,
    ticks: &mut HashSet<i32>,
) -> Vec<Sample> {
    let mut plants = Vec::new();
    for r in rounds {
        let Some(start) = r.freeze_end_tick else {
            continue;
        };
        let Some(b) = events
            .bomb
            .iter()
            .find(|b| b.event == "finish_plant" && b.tick > start && b.tick <= r.end_tick)
        else {
            continue;
        };
        let (Some(id), Some(pos)) = (b.steamid.filter(|id| *id != 0), point(b.x, b.y, b.z)) else {
            continue;
        };
        if events.kills.iter().any(|k| k.tick == b.tick)
            || events.damages.iter().any(|d| d.tick == b.tick)
        {
            continue;
        }
        let samples: Vec<_> = (0..4)
            .map(|n| b.tick - 1 - (n as f32 * rate).round() as i32)
            .filter(|t| *t >= start)
            .collect();
        ticks.extend(&samples);
        plants.push(Sample {
            tick: b.tick,
            planter: id,
            bomb: pos,
            start,
            samples,
        });
    }
    plants
}

pub(crate) fn support(
    events: &EventDatasets,
    plants: Vec<Sample>,
    states: &[PlayerState],
    rate: f32,
    nav: &[u8],
    mesh: &[u8],
) -> Result<BTreeMap<i32, Weights>, String> {
    let mut result = BTreeMap::new();
    if plants.is_empty() {
        return Ok(result);
    }
    let site = Site {
        nav: Nav::from_bytes(nav).map_err(|e| e.to_string())?,
        geometry: if mesh.is_empty() {
            None
        } else {
            Some(VisibilityMesh::build(
                Mesh::from_bytes(mesh).map_err(|e| e.to_string())?,
            ))
        },
    };
    let guns = awpy::weapons::weapon_classes()
        .filter_map(awpy::weapon_info)
        .filter(|w| matches!(w.slot, WeaponSlot::Primary | WeaponSlot::Secondary))
        .map(|w| w.name)
        .collect();
    for Sample {
        tick,
        planter,
        bomb,
        start,
        samples,
    } in plants
    {
        let Some(area) = site.area(bomb) else {
            continue;
        };
        let mut plant = Plant {
            site: &site,
            bomb,
            area,
            planter,
            weights: Weights::new(),
        };
        let first = (tick - (5.25 * rate).round() as i32).max(start);
        let mut hit = |when,
                       attacker_side: Option<&str>,
                       victim_side: Option<&str>,
                       attacker: Option<u64>,
                       victim: Option<u64>,
                       pos: Option<Point>,
                       trade: Option<(i32, u64)>| {
            if !(first..tick).contains(&when)
                || attacker_side != Some("terrorist")
                || victim_side != Some("counter-terrorist")
                || attacker.unwrap_or(0) == 0
                || victim.unwrap_or(0) == 0
            {
                return;
            }
            if let Some(pos) = pos {
                let w = site.weight(pos, bomb, area);
                plant.observe(attacker, w);
                if let Some((death, entry)) = trade
                    && death >= first
                {
                    plant.observe(Some(entry), w);
                }
            }
        };
        for e in &events.kills {
            hit(
                e.tick,
                e.attacker_side.as_deref(),
                e.victim_side.as_deref(),
                e.attacker_steamid,
                e.victim_steamid,
                point(e.victim_x, e.victim_y, e.victim_z),
                e.traded_death_tick.zip(e.traded_steamid),
            );
        }
        for e in &events.damages {
            hit(
                e.tick,
                e.attacker_side.as_deref(),
                e.victim_side.as_deref(),
                e.attacker_steamid,
                e.victim_steamid,
                point(e.victim_x, e.victim_y, e.victim_z),
                None,
            );
        }
        for e in &events.blinds {
            if e.duration.is_finite() && e.duration > 0.0 {
                hit(
                    e.tick,
                    e.attacker_side.as_deref(),
                    e.victim_side.as_deref(),
                    e.attacker_steamid,
                    e.victim_steamid,
                    point(e.victim_x, e.victim_y, e.victim_z),
                    None,
                );
            }
        }
        for t in samples {
            let begin = states.partition_point(|p| p.tick < t);
            let end = states.partition_point(|p| p.tick <= t);
            plant.cover(&states[begin..end], &guns);
        }
        result.insert(tick, plant.weights);
    }
    Ok(result)
}
