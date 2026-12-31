use std::collections::{BTreeMap, HashMap, HashSet};

use awpy::datasets::{EventDatasets, Projectiles};
use awpy::{Entity, FieldValue, Parser, PlayerEvent, Serializer, WeaponSlot};
use serde::Serialize;

type Point = [i32; 3];

#[derive(Serialize)]
pub struct Effects {
    plant_positions: BTreeMap<i32, Point>,
    flights: Vec<Flight>,
    areas: Vec<Area>,
    bursts: Vec<Burst>,
    shots: BTreeMap<String, Vec<i32>>,
    scopes: Vec<Scope>,
    ammo: Vec<Ammo>,
    blinds: Vec<(i32, String, f32)>,
    blasts: Vec<i32>,
    bomb_actions: Vec<BombAction>,
}

// Camera services record the actual FOV at each zoom level. PlayerState
// only exposes a boolean, so collect intervals in the existing effects pass.
#[derive(Serialize)]
struct Scope {
    id: String,
    start: i32,
    end: i32,
    fov: u8,
}

struct CameraKeys {
    scoped: Option<u64>,
    fov: Option<u64>,
    weapon: Option<u64>,
    health: Option<u64>,
    controller: Option<u64>,
    steamid: Option<u64>,
    name: Option<u64>,
}

impl CameraKeys {
    fn new(pawn: &Serializer, controller: &Serializer) -> Self {
        Self {
            scoped: pawn.resolve_field_key("m_bIsScoped"),
            fov: pawn.resolve_field_key("m_pCameraServices.m_iFOV"),
            weapon: pawn.resolve_field_key("m_pWeaponServices.m_hActiveWeapon"),
            health: pawn.resolve_field_key("m_iHealth"),
            controller: pawn.resolve_field_key("m_hController"),
            steamid: controller.resolve_field_key("m_steamID"),
            name: controller.resolve_field_key("m_iszPlayerName"),
        }
    }

    fn read(&self, pawn: &Entity) -> Option<u8> {
        if !pawn.active || !pawn.get_bool(self.scoped) || pawn.get_i64(self.health) <= 0 {
            return None;
        }
        let fov = pawn.get_i64(self.fov);
        (1..90).contains(&fov).then_some(fov as u8)
    }
}

// Record the two counters as sent by the demo. In particular, a reserve
// can count spare magazines. Inferring it from shots loses partial reloads.
#[derive(Serialize)]
struct Ammo {
    id: String,
    start: i32,
    end: i32,
    magazine: u16,
    reserve: u16,
}

fn ammo_classes() -> impl Iterator<Item = &'static str> {
    awpy::weapons::weapon_classes().filter(|name| {
        awpy::weapon_info(name).is_some_and(|info| {
            matches!(info.slot, WeaponSlot::Primary | WeaponSlot::Secondary) || info.name == "taser"
        })
    })
}

#[derive(Default)]
struct AmmoHistory {
    fields: HashMap<i32, (Option<u64>, Option<u64>)>,
    // Controller handles include the serial, so a reused slot starts fresh.
    current: HashMap<u32, usize>,
    previous_tick: Option<i32>,
    intervals: Vec<Ammo>,
}

impl AmmoHistory {
    fn observe(&mut self, ctx: &awpy::Context, keys: &CameraKeys) {
        let entities = ctx.entities();
        let tick = ctx.tick();
        // Only the held entity may change on a shot or reload. Read the
        // active handle even when the pawn itself has no delta this tick.
        for (_, pawn) in entities.iter() {
            if !pawn.active
                || pawn.class_name.as_ref() != "CCSPlayerPawn"
                || pawn.get_i64(keys.health) <= 0
            {
                continue;
            }
            let Some(handle) = pawn.get_handle(keys.controller) else {
                continue;
            };
            let Some(weapon) = pawn
                .get_handle(keys.weapon)
                .and_then(|h| entities.get_by_handle(h))
            else {
                continue;
            };
            let (clip, reserve) = *self.fields.entry(weapon.class_id).or_insert_with(|| {
                let field = |name| {
                    ctx.serializers()
                        .get(&weapon.class_name)?
                        .resolve_field_key(name)
                };
                (field("m_iClip1"), field("m_pReserveAmmo.0"))
            });
            let count = |key| {
                weapon.field_value(key)?;
                u16::try_from(weapon.get_i64(key)).ok()
            };
            let (Some(magazine), Some(reserve)) = (count(clip), count(reserve)) else {
                continue;
            };
            if let Some(&slot) = self.current.get(&handle) {
                let last = &mut self.intervals[slot];
                if Some(last.end) == self.previous_tick
                    && last.magazine == magazine
                    && last.reserve == reserve
                {
                    last.end = tick;
                    continue;
                }
            }
            let Some(owner) = entities.get_by_handle(handle) else {
                continue;
            };
            let Some(name) = owner.get_string(keys.name) else {
                continue;
            };
            self.current.insert(handle, self.intervals.len());
            self.intervals.push(Ammo {
                id: super::identity(owner.get_u64(keys.steamid), &name),
                start: tick,
                end: tick,
                magazine,
                reserve,
            });
        }
        self.previous_tick = Some(tick);
    }
}

#[derive(Default)]
struct Cameras {
    keys: Option<CameraKeys>,
    ammo: AmmoHistory,
    // Pawn index -> (serial, controller handle, open interval).
    active: HashMap<i32, (u32, u32, usize)>,
    scopes: Vec<Scope>,
}

impl Cameras {
    fn observe(&mut self, ctx: &awpy::Context) {
        let (Some(pawn), Some(controller)) = (
            ctx.serializers().get("CCSPlayerPawn"),
            ctx.serializers().get("CCSPlayerController"),
        ) else {
            return;
        };
        let keys = self
            .keys
            .get_or_insert_with(|| CameraKeys::new(pawn, controller));
        self.ammo.observe(ctx, keys);
        let entities = ctx.entities();
        // A stationary camera need not have an update on every tick.
        // End the interval at the last valid tick, including on slot reuse.
        self.active.retain(|&index, &mut (serial, handle, slot)| {
            let Some(pawn) = entities.get(index) else {
                return false;
            };
            let scope = &mut self.scopes[slot];
            if pawn.id().serial != serial
                || keys.read(pawn) != Some(scope.fov)
                || pawn.get_handle(keys.controller) != Some(handle)
            {
                return false;
            }
            scope.end = ctx.tick();
            true
        });
        for &index in entities.updated_indices() {
            let Some(pawn) = entities.get(index) else {
                continue;
            };
            if pawn.class_name.as_ref() != "CCSPlayerPawn" || self.active.contains_key(&index) {
                continue;
            }
            let Some(fov) = keys.read(pawn) else { continue };
            let Some(handle) = pawn.get_handle(keys.controller) else {
                continue;
            };
            let Some(owner) = entities.get_by_handle(handle) else {
                continue;
            };
            let Some(name) = owner.get_string(keys.name) else {
                continue;
            };
            let id = super::identity(owner.get_u64(keys.steamid), &name);
            self.active
                .insert(index, (pawn.id().serial, handle, self.scopes.len()));
            self.scopes.push(Scope {
                id,
                start: ctx.tick(),
                end: ctx.tick(),
                fov,
            });
        }
    }
}

#[derive(Serialize)]
struct BombAction {
    tick: i32,
    kind: String,
    actor: Option<String>,
    position: Option<Point>,
}

#[derive(Serialize)]
struct Flight {
    kind: String,
    thrower: Option<String>,
    start: i32,
    end: i32,
    // Tick and world XYZ. Awpy emits the first sample and each observed change.
    points: Vec<[i32; 4]>,
}

#[derive(Serialize)]
struct Area {
    kind: &'static str,
    start: i32,
    end: i32,
    center: Point,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    cells: Vec<(i32, Vec<Point>)>,
}

#[derive(Serialize)]
struct Burst {
    tick: i32,
    kind: &'static str,
    at: Point,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    side: Option<String>,
    #[serde(skip)]
    entity: Option<i32>,
}

fn coordinates(x: f32, y: f32, z: f32) -> Point {
    [x, y, z].map(|v| v.round() as i32)
}

fn burst(event: &PlayerEvent) -> Option<Burst> {
    let kind = match event.name.as_str() {
        "hegrenade_detonate" => "he",
        "flashbang_detonate" => "flashbang",
        "smokegrenade_detonate" => "smoke",
        "inferno_startburn" => "fire",
        "decoy_detonate" => "decoy",
        _ => return None,
    };
    let value = |k| {
        event
            .keys
            .iter()
            .find(|(name, _)| name == k)
            .map(|(_, v)| v)
    };
    let coord = |k| value(k)?.parse::<f32>().ok().filter(|v| v.is_finite());
    let thrower = event.players.iter().find(|p| p.role == "userid");
    Some(Burst {
        tick: event.tick,
        kind,
        actor: thrower.and_then(|p| p.name.clone()),
        side: thrower.and_then(|p| p.side.clone()),
        at: coordinates(coord("x")?, coord("y")?, coord("z")?),
        entity: value("entityid").and_then(|v| v.parse().ok()),
    })
}

// Modern demos network world-space flame positions. Older builds network XYZ
// offsets from the inferno origin. Inspect the demo's serializer for each layout.
struct FlameKeys {
    burning: Option<u64>,
    position: Option<u64>,
    delta: [Option<u64>; 3],
}

struct InfernoKeys {
    count: Option<u64>,
    flames: Vec<FlameKeys>,
}

impl InfernoKeys {
    fn new(ser: &Serializer) -> Self {
        let flames = (0..64)
            .map(|i| {
                let key = |name: &str| ser.resolve_field_key(&format!("{name}.{i}"));
                FlameKeys {
                    burning: key("m_bFireIsBurning"),
                    position: key("m_firePositions"),
                    delta: ["m_fireXDelta", "m_fireYDelta", "m_fireZDelta"].map(key),
                }
            })
            .collect();
        Self {
            count: ser.resolve_field_key("m_fireCount"),
            flames,
        }
    }

    fn burning_cells(&self, entity: &Entity, origin: Point) -> Option<Vec<Point>> {
        entity.field_value(self.count)?;
        let count = entity.get_i64(self.count).clamp(0, 64) as usize;
        let mut points = Vec::new();
        for keys in &self.flames[..count] {
            keys.burning?;
            if !entity.get_bool(keys.burning) {
                continue;
            }
            let point = match entity.field_value(keys.position) {
                Some(FieldValue::Vector3(v)) => coordinates(v[0], v[1], v[2]),
                _ if keys.delta.iter().all(Option::is_some) => {
                    std::array::from_fn(|i| origin[i] + entity.get_i64(keys.delta[i]) as i32)
                }
                _ => return None,
            };
            points.push(point);
        }
        Some(points)
    }
}

// Awpy's plant event locates the planter. Prefer the planted device's own
// network origin, which can arrive in a later packet than the game event.
fn planted_position(ctx: &awpy::Context) -> Option<Point> {
    let serializer = ctx.serializers().get("CPlantedC4")?;
    let entity = ctx.entities().iter().map(|(_, e)| e).find(|e| {
        e.active
            && e.class_name.as_ref() == "CPlantedC4"
            && e.get_bool(serializer.resolve_field_key("m_bBombTicking"))
    })?;
    let axis = |name| {
        let field = |part| {
            serializer.resolve_field_key(&format!(
                "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_{part}{name}"
            ))
        };
        let cell = field("cell");
        let offset = field("vec");
        entity.field_value(cell)?;
        entity.field_value(offset)?;
        Some(
            awpy::cell_to_world(entity.get_i64(cell) as i32, entity.get_f32(offset)).round() as i32,
        )
    };
    Some([axis("X")?, axis("Y")?, axis("Z")?])
}

pub fn collect(
    parser: &Parser,
    events: &EventDatasets,
    projectiles: Projectiles,
    scoreboard: &mut super::scoreboard::Scoreboard,
    observations: &mut super::postplant::Observations,
) -> awpy::Result<Effects> {
    let mut areas = Vec::new();
    let mut effect_owners = HashMap::new();
    let mut fire_windows: HashMap<(i32, u32), Vec<usize>> = HashMap::new();
    for f in projectiles.fires {
        effect_owners.insert(
            ("fire", f.start_tick, f.entity_id),
            (f.thrower_name, f.thrower_side),
        );
        fire_windows
            .entry((f.entity_id, f.entity_serial))
            .or_default()
            .push(areas.len());
        areas.push(Area {
            kind: "fire",
            start: f.start_tick,
            end: f.end_tick,
            center: coordinates(f.x, f.y, f.z),
            cells: Vec::new(),
        });
    }
    let mut smoke_windows = HashMap::new();
    for s in projectiles.smokes {
        effect_owners.insert(
            ("smoke", s.start_tick, s.entity_id),
            (s.thrower_name, s.thrower_side),
        );
        smoke_windows.insert((s.entity_id, s.entity_serial), (s.start_tick, s.end_tick));
        areas.push(Area {
            kind: "smoke",
            start: s.start_tick,
            end: s.end_tick,
            center: coordinates(s.x, s.y, s.z),
            cells: Vec::new(),
        });
    }

    super::report_progress("events", 0);
    let mut plant_positions = BTreeMap::new();
    let mut pending_plant = None;
    let detonations = parser.events_with_players(&HashSet::from([
        "hegrenade_detonate",
        "flashbang_detonate",
        "smokegrenade_detonate",
        "inferno_startburn",
        "decoy_detonate",
    ]))?;
    let mut bursts: Vec<_> = detonations.iter().filter_map(burst).collect();
    for det in &mut bursts {
        // Inferno events can omit userid. Awpy also tracks the owner of the
        // new fire or smoke entity at this exact tick.
        if let Some(id) = det.entity
            && let Some((actor, side)) = effect_owners.remove(&(det.kind, det.tick, id))
            && (det.actor.is_none() || det.actor == actor)
        {
            det.actor = det.actor.take().or(actor);
            det.side = det.side.take().or(side);
        }
    }
    super::report_progress("effects", 0);
    let mut inferno_keys = None;
    let mut cameras = Cameras::default();
    parser.run_to_end_with_events_filtered(
        &[
            "CInferno",
            "CCSTeam",
            "CCSGameRulesProxy",
            "CPlantedC4",
            "CCSPlayerPawn",
            "CCSPlayerController",
        ]
        .into_iter()
        .chain(ammo_classes())
        .collect(),
        |ctx, events| {
            cameras.observe(ctx);
            scoreboard.observe(ctx, events);
            observations.observe(ctx);
            for e in events {
                match e.name.as_str() {
                    "bomb_planted" => pending_plant = Some(e.tick),
                    "bomb_exploded" => {
                        observations.blasts.insert(e.tick);
                        pending_plant = None;
                    }
                    "bomb_defused" | "round_end" => pending_plant = None,
                    _ => {}
                }
            }
            if let Some(start) = pending_plant
                && let Some(position) = planted_position(ctx)
            {
                plant_positions.insert(start, position);
                pending_plant = None;
            }
            let Some(serializer) = ctx.serializers().get("CInferno") else {
                return;
            };
            let keys = inferno_keys.get_or_insert_with(|| InfernoKeys::new(serializer));
            for &idx in ctx.entities().updated_indices() {
                let Some(entity) = ctx.entities().get(idx) else {
                    continue;
                };
                if !entity.active || entity.class_name.as_ref() != "CInferno" {
                    continue;
                }
                let id = entity.id();
                let Some(windows) = fire_windows.get(&(id.index, id.serial)) else {
                    continue;
                };
                for &index in windows {
                    let area = &mut areas[index];
                    let tick = ctx.tick();
                    if tick < area.start || tick > area.end {
                        continue;
                    }
                    if let Some(cells) = keys.burning_cells(entity, area.center)
                        && area
                            .cells
                            .last()
                            .is_none_or(|(_, previous)| *previous != cells)
                    {
                        area.cells.push((tick, cells));
                    }
                }
            }
        },
    )?;

    // A slot can be reused, and one projectile can leave and re-enter the PVS.
    // Keep each observed stretch separate so the map never invents a connecting flight.
    let mut tracks = BTreeMap::new();
    for g in projectiles.grenades {
        let track = tracks
            .entry((g.entity_id, g.entity_serial, g.start_tick))
            .or_insert_with(|| Flight {
                kind: g.grenade_type,
                thrower: g
                    .thrower_name
                    .as_ref()
                    .map(|name| super::identity(g.thrower_steamid, name)),
                start: g.start_tick,
                end: g.end_tick,
                points: Vec::new(),
            });
        let [x, y, z] = coordinates(g.x, g.y, g.z);
        track.points.push([g.tick, x, y, z]);
    }
    let mut flights = Vec::new();
    for ((id, serial, _), mut track) in tracks {
        if track.kind == "smoke"
            && let Some(&(deployed, expired)) = smoke_windows.get(&(id, serial))
            && track.start <= expired
        {
            track.end = track.end.min(deployed - 1);
        }
        for det in &bursts {
            if det.entity == Some(id)
                && det.kind == track.kind
                && det.tick >= track.start
                && det.tick <= track.end
            {
                track.end = det.tick - 1;
            }
        }
        track.points.retain(|p| p[0] <= track.end);
        if !track.points.is_empty() {
            flights.push(track);
        }
    }

    let guns: HashSet<_> = ammo_classes()
        .filter_map(awpy::weapon_info)
        .map(|w| w.name)
        .collect();
    let mut shot_ticks: BTreeMap<String, Vec<i32>> = BTreeMap::new();
    for shot in &events.shots {
        let weapon = shot
            .weapon
            .trim_start_matches("weapon_")
            .trim_end_matches("_off");
        if !guns.contains(weapon) {
            continue;
        }
        if let Some(name) = shot.name.as_ref() {
            shot_ticks
                .entry(super::identity(shot.steamid, name))
                .or_default()
                .push(shot.tick);
        }
    }
    let blinds = events
        .blinds
        .iter()
        .filter_map(|b| {
            let id = super::identity(b.victim_steamid, b.victim_name.as_ref()?);
            (b.duration.is_finite() && b.duration > 0.).then_some((b.tick, id, b.duration))
        })
        .collect();
    let mut blasts: Vec<_> = observations.blasts.iter().copied().collect();
    blasts.sort_unstable();
    let bomb_actions = events
        .bomb
        .iter()
        .map(|e| BombAction {
            tick: e.tick,
            kind: e.event.clone(),
            actor: e.name.as_ref().map(|name| super::identity(e.steamid, name)),
            position: match (e.x, e.y, e.z) {
                (Some(x), Some(y), Some(z)) => Some(coordinates(x, y, z)),
                _ => None,
            },
        })
        .collect();
    Ok(Effects {
        bomb_actions,
        scopes: cameras.scopes,
        ammo: cameras.ammo.intervals,
        blinds,
        blasts,
        plant_positions,
        flights,
        areas,
        bursts,
        shots: shot_ticks,
    })
}
