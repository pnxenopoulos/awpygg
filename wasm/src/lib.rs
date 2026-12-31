mod effects;
mod plant_credit;
mod player_stats;
pub mod postplant;
mod scoreboard;

// The worker consumes these milestones while Awpy's synchronous WASM passes run.
// Native example exports use exactly the same encoder without browser callbacks.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(
    inline_js = "export function reportProgress(stage, tick) { globalThis.dispatchEvent?.(new CustomEvent('awpygg-progress', {detail: {stage, tick}})); }"
)]
extern "C" {
    #[wasm_bindgen(js_name = reportProgress)]
    fn report_progress(stage: &str, tick: i32);
}
#[cfg(not(target_arch = "wasm32"))]
fn report_progress(_: &str, _: i32) {}

use awpy::{DatasetSelection, EventDatasetSelection, Parser, PlayerState, ProjectileSelection};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Demo {
    parser: Option<Parser>,
    chunks: Vec<Chunk>,
}

#[derive(Serialize)]
struct Player {
    id: String,
    name: String,
}

fn identity(steamid: Option<u64>, name: &str) -> String {
    steamid
        .filter(|id| *id != 0)
        .map_or_else(|| format!("bot/{name}"), |id| id.to_string())
}

#[wasm_bindgen]
impl Demo {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>) -> Result<Demo, String> {
        let parser = Parser::from_bytes(bytes);
        parser.verify().map_err(|e| e.to_string())?;
        Ok(Self {
            parser: Some(parser),
            chunks: Vec::new(),
        })
    }

    pub fn map_name(&self) -> Result<String, String> {
        Ok(self
            .parser
            .as_ref()
            .ok_or("This demo has already been indexed.")?
            .file_header()
            .map_err(|e| e.to_string())?
            .map_name
            .unwrap_or_default())
    }

    pub fn index(&mut self) -> Result<String, String> {
        self.index_with_map(&[], &[])
    }

    pub fn index_with_map(&mut self, nav: &[u8], mesh: &[u8]) -> Result<String, String> {
        let parser = self
            .parser
            .take()
            .ok_or("This demo has already been indexed.")?;
        let header = parser.file_header().map_err(|e| e.to_string())?;
        let interval = parser
            .parse_init()
            .map_err(|e| e.to_string())?
            .tick_interval();
        // Share one entity replay for rounds, combat and grenade trajectories.
        // Keep snapshots in decode() so we can encode frames as they arrive.
        let inputs = parser
            .collect_datasets(DatasetSelection {
                rounds: true,
                players: true,
                events: EventDatasetSelection::ALL,
                projectiles: ProjectileSelection::ALL,
                ..Default::default()
            })
            .map_err(|e| e.to_string())?;
        let data = &inputs.events;
        let rate = parser.tickrate();
        let mut observations = postplant::Observations::new(&inputs.rounds, &data.bomb);
        let mut scoreboard = scoreboard::Scoreboard::new(&inputs.rounds);
        let effects = effects::collect(
            &parser,
            data,
            inputs.projectiles,
            &mut scoreboard,
            &mut observations,
        )
        .map_err(|e| e.to_string())?;
        let bounded = postplant::bound_rounds(&inputs.rounds, &data.bomb, &observations.blasts);
        let rounds = bounded.as_slice();
        observations.trim(rounds, &data.bomb);
        let first = rounds
            .first()
            .ok_or("This recording contains no completed rounds.")?;
        let start = first
            .start_tick
            .or(first.freeze_end_tick)
            .unwrap_or(0)
            .max(0);
        let end = rounds.last().unwrap().end_tick;
        let mut ticks = HashSet::new();
        observations.sample_ticks(rate, &mut ticks);
        let plants = if nav.is_empty() {
            Vec::new()
        } else {
            plant_credit::plan(data, rounds, rate, &mut ticks)
        };
        report_progress("start", start);
        report_progress("end", end);
        let (chunks, states) = decode(&parser, ticks, start, end)?;
        // The remaining calculations use only samples and events. Reuse the
        // source file allocation for the visibility mesh and final frame buffer.
        drop(parser);
        self.chunks = chunks;
        report_progress("stats", 0);
        let support = plant_credit::support(data, plants, &states, rate, nav, mesh)?;
        let postplant = observations.finish(rate, &states, nav)?;
        let mut events = Vec::new();
        let assists = awpy::stats::kill_assists(&data.kills, &data.blinds, rounds, rate);
        for (kill, helpers) in data.kills.iter().zip(assists) {
            events.push(serde_json::json!({
                "tick": kill.tick, "kind": "kill",
                "actor": kill.attacker_name, "target": kill.victim_name,
                "actor_id": kill.attacker_steamid.map(|id| id.to_string()),
                "target_id": kill.victim_steamid.map(|id| id.to_string()),
                "traded_death_tick": kill.traded_death_tick,
                "traded_id": kill.traded_steamid.map(|id| id.to_string()),
                "flashers": helpers.into_iter().filter(|(id,(_,flash))| *id!=0 && *flash).map(|(id,_)| id.to_string()).collect::<Vec<_>>(),
                "side": kill.attacker_side, "target_side": kill.victim_side,
            }));
        }
        for bomb in &data.bomb {
            if matches!(bomb.event.as_str(), "finish_plant" | "defuse") {
                events.push(
                    serde_json::json!({"tick":bomb.tick, "kind":bomb.event, "actor":bomb.name, "actor_id":bomb.steamid.filter(|id| *id!=0).map(|id|id.to_string()),
                        "mixed_combat":data.kills.iter().any(|e|e.tick==bomb.tick) || data.damages.iter().any(|e|e.tick==bomb.tick),
                        "support":support.get(&bomb.tick), "site":bomb.bombsite, "x":bomb.x, "y":bomb.y, "z":bomb.z}),
                );
            }
        }
        let round_stats = player_stats::by_round(data, rounds, rate);
        let clans: HashMap<_, _> = inputs
            .players
            .iter()
            .filter_map(|p| {
                Some((
                    identity(p.steamid, p.name.as_deref()?),
                    p.team_clan_name.as_ref()?,
                ))
            })
            .collect();
        #[derive(Serialize)]
        struct ReplayIndex<'a> {
            version: u8,
            map: Option<String>,
            rate: f32,
            rounds: &'a [awpy::Round],
            decision_ticks: BTreeMap<i32, i32>,
            postplant: BTreeMap<i32, postplant::PlantState>,
            clans: HashMap<String, &'a String>,
            events: Vec<serde_json::Value>,
            attack_ticks: BTreeMap<i32, Vec<player_stats::Attack>>,
            round_stats: Vec<BTreeMap<u64, player_stats::RoundPlayer>>,
            effects: effects::Effects,
            scoreboard: scoreboard::Scoreboard,
        }
        serde_json::to_string(&ReplayIndex {
            version: 13,
            postplant,
            map: header.map_name,
            rate: interval.recip(),
            rounds: &inputs.rounds,
            decision_ticks: rounds
                .iter()
                .zip(&inputs.rounds)
                .filter(|(r, original)| r.end_tick < original.end_tick)
                .map(|(r, _)| (r.round_num, r.end_tick))
                .collect(),
            clans,
            round_stats,
            attack_ticks: player_stats::attack_ticks(data),
            events,
            effects,
            scoreboard,
        })
        .map_err(|e| e.to_string())
    }

    /// Assemble the frame blocks into one transferable buffer.
    pub fn frames(self) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        for chunk in self.chunks {
            chunk.finish(&mut out)?;
        }
        if out.is_empty() {
            return Err("No player positions found.".into());
        }
        Ok(out)
    }
}

/// Fill the parser's input buffer directly from a browser File stream.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub struct DemoBuffer(Vec<u8>);

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl DemoBuffer {
    #[wasm_bindgen(constructor)]
    pub fn new(len: usize) -> Result<DemoBuffer, String> {
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(len)
            .map_err(|_| "Not enough memory for this demo.")?;
        bytes.resize(len, 0);
        Ok(Self(bytes))
    }

    pub fn offset(&mut self) -> usize {
        self.0.as_mut_ptr() as usize
    }

    pub fn open(self) -> Result<Demo, String> {
        Demo::new(self.0)
    }
}

// Awpy constructs accumulators via Default, without a caller-provided context.
// Each browser worker runs one synchronous, single-threaded snapshot query.
// Supply the sparse sample plan only for that query, including on failure.
#[cfg(target_arch = "wasm32")]
thread_local! {
    static SAMPLE_TICKS: std::cell::RefCell<HashSet<i32>> = std::cell::RefCell::default();
}

fn decode(
    parser: &Parser,
    ticks: HashSet<i32>,
    start: i32,
    end: i32,
) -> Result<(Vec<Chunk>, Vec<PlayerState>), String> {
    #[cfg(target_arch = "wasm32")]
    SAMPLE_TICKS.replace(ticks);
    let result = parser.snapshots_query_chunks::<Chunk>(None, &HashSet::new(), start, end);
    #[cfg(target_arch = "wasm32")]
    SAMPLE_TICKS.take();
    let chunks = result.map_err(|e| e.to_string())?;

    #[cfg(target_arch = "wasm32")]
    let mut chunks = chunks;
    #[cfg(target_arch = "wasm32")]
    let states = chunks
        .iter_mut()
        .flat_map(|c| std::mem::take(&mut c.samples))
        .collect::<Vec<_>>();
    // Native exports can use multiple threads. Query only the sparse samples
    // once, independently of how Awpy distributes its parallel frame chunks.
    #[cfg(not(target_arch = "wasm32"))]
    let states = if ticks.is_empty() {
        Vec::new()
    } else {
        parser
            .snapshots_query(None, &ticks, start, end)
            .map_err(|e| e.to_string())?
    };
    Ok((chunks, states))
}

// Each chunk carries its own dictionary followed by binary tick records.
// The browser indexes the records in place and only expands the visible tick.
#[derive(Default)]
struct Chunk {
    players: Vec<Player>,
    // Per player, store only changes to the complete carried item list.
    inventories: Vec<Vec<(i32, String)>>,
    ids: HashMap<u64, u16>,
    bots: HashMap<String, u16>,
    #[cfg(target_arch = "wasm32")]
    samples: Vec<PlayerState>,
    #[cfg(target_arch = "wasm32")]
    sampling: bool,
    blocks: Vec<Vec<u8>>,
    weapons: Vec<&'static str>,
    weapon_ids: HashMap<&'static str, u16>,
    bytes: Vec<u8>,
    tick: Option<i32>,
    count_pos: usize,
    count: u16,
}

impl Chunk {
    fn close_tick(&mut self) {
        if self.tick.is_some() {
            self.bytes[self.count_pos..self.count_pos + 2]
                .copy_from_slice(&self.count.to_le_bytes());
        }
    }

    fn finish(mut self, out: &mut Vec<u8>) -> Result<(), String> {
        self.close_tick();
        let dict = serde_json::to_vec(&serde_json::json!({
            "rowBytes": 38, "players": self.players, "weapons": self.weapons,
            "inventories": self.inventories,
        }))
        .map_err(|e| e.to_string())?;
        let size = self.blocks.iter().map(Vec::len).sum::<usize>() + self.bytes.len();
        out.reserve_exact(8 + dict.len() + size);
        out.extend((dict.len() as u32).to_le_bytes());
        out.extend((size as u32).to_le_bytes());
        out.extend(dict);
        for block in self.blocks {
            out.extend_from_slice(&block);
        }
        out.append(&mut self.bytes);
        Ok(())
    }
}

// Keep frame allocations bounded, avoiding repeated doubling of a match-sized Vec.
const BLOCK: usize = 512 * 1024;

impl Extend<PlayerState> for Chunk {
    fn extend<I: IntoIterator<Item = PlayerState>>(&mut self, states: I) {
        for s in states {
            #[cfg(target_arch = "wasm32")]
            {
                if self.tick != Some(s.tick) {
                    self.sampling = SAMPLE_TICKS.with_borrow(|ticks| ticks.contains(&s.tick));
                }
                if self.sampling {
                    self.samples.push(s.clone());
                }
            }
            let side = match s.side {
                Some("terrorist") => 2,
                Some("counter-terrorist") => 3,
                _ => continue,
            };
            let Some(name) = s.name.filter(|v| !v.is_empty()) else {
                continue;
            };
            if self.tick != Some(s.tick) {
                #[cfg(target_arch = "wasm32")]
                if self
                    .tick
                    .is_none_or(|previous| previous / 1024 != s.tick / 1024)
                {
                    report_progress("frames", s.tick);
                }
                self.close_tick();
                if self.bytes.capacity() == 0 || self.bytes.len() >= BLOCK {
                    let block =
                        std::mem::replace(&mut self.bytes, Vec::with_capacity(BLOCK + 4096));
                    if !block.is_empty() {
                        self.blocks.push(block);
                    }
                }
                self.tick = Some(s.tick);
                self.bytes.extend(s.tick.to_le_bytes());
                self.count_pos = self.bytes.len();
                self.bytes.extend([0, 0]);
                self.count = 0;
            }
            let existing = match s.steamid {
                Some(id) if id != 0 => self.ids.get(&id),
                _ => self.bots.get(&name),
            };
            let slot = if let Some(slot) = existing {
                *slot
            } else {
                let slot = self.players.len() as u16;
                if let Some(id) = s.steamid.filter(|id| *id != 0) {
                    self.ids.insert(id, slot);
                } else {
                    self.bots.insert(name.clone(), slot);
                }
                self.players.push(Player {
                    id: identity(s.steamid, &name),
                    name,
                });
                self.inventories.push(Vec::new());
                slot
            };
            let mut weapon_id = |name| {
                *self.weapon_ids.entry(name).or_insert_with(|| {
                    let slot = self.weapons.len() as u16;
                    self.weapons.push(name);
                    slot
                })
            };
            let active = weapon_id(s.active_weapon.unwrap_or(""));
            let primary = weapon_id(s.primary_weapon.unwrap_or(""));
            self.bytes.extend(slot.to_le_bytes());
            self.bytes.push(side);
            self.bytes.push(s.health.clamp(0, 255) as u8);
            self.bytes.push(s.armor.clamp(0, 255) as u8);
            self.bytes.push(
                u8::from(s.has_bomb)
                    | (u8::from(s.has_defuser) << 1)
                    | (u8::from(s.has_helmet) << 2)
                    | (u8::from(s.is_defusing) << 3)
                    | (u8::from(s.is_crouched) << 4)
                    | (u8::from(s.is_walking) << 5)
                    | (u8::from(s.is_jumping) << 6)
                    | (u8::from(s.is_reloading == Some(true)) << 7),
            );
            // Retain the snapshot precision for the model's 3D bomb distances.
            for axis in [s.x, s.y, s.z] {
                self.bytes
                    .extend(axis.unwrap_or(i32::MIN as f32).to_le_bytes());
            }
            // Keep sub-degree view angles without adding floats to every tick.
            let yaw = (s.yaw + 180.0).rem_euclid(360.0) - 180.0;
            self.bytes
                .extend(((yaw * 100.0).round() as i16).to_le_bytes());
            self.bytes
                .extend((s.money.clamp(0, 65535) as u16).to_le_bytes());
            self.bytes.extend(active.to_le_bytes());
            // Awpy combines fire grenades in its count column; the inventory
            // distinguishes a picked-up molotov from an incendiary on either side.
            let inventory_molotovs = s
                .inventory
                .split(',')
                .filter(|name| *name == "molotov")
                .count() as i32;
            // Thrown weapons can linger in the inventory for a tick after the
            // ammo count changes. Keep the loadout total equal to Awpy's count.
            let molotovs = inventory_molotovs.min(s.fire_grenades);
            for count in [
                s.he_grenades,
                s.flashbangs,
                s.smoke_grenades,
                molotovs,
                s.fire_grenades - molotovs,
                s.decoy_grenades,
            ] {
                self.bytes.push(count.clamp(0, 255) as u8);
            }
            self.bytes.extend(primary.to_le_bytes());
            self.bytes
                .extend((s.equipment_value.clamp(0, 65535) as u16).to_le_bytes());
            self.bytes
                .extend(weapon_id(s.secondary_weapon.unwrap_or("")).to_le_bytes());
            self.bytes
                .extend(((s.pitch * 100.0).round() as i16).to_le_bytes());
            let changes = &mut self.inventories[slot as usize];
            if s.health > 0
                && changes
                    .last()
                    .is_none_or(|(_, items)| *items != s.inventory)
            {
                changes.push((s.tick, s.inventory));
            }
            self.count += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_blocks_keep_tick_boundaries_and_player_slots() {
        // A player can change their display name. Bots have no stable Steam ID.
        let mut chunk = Chunk::default();
        let ticks = 5000;
        for tick in 0..ticks {
            for (id, name) in [
                (Some(42), if tick == 0 { "first" } else { "alias" }),
                (Some(0), "bot A"),
                (None, "bot B"),
            ] {
                chunk.extend([PlayerState {
                    tick,
                    side: Some("terrorist"),
                    name: Some(name.into()),
                    steamid: id,
                    health: 100,
                    inventory: if tick < 20 { "knife" } else { "knife,glock" }.into(),
                    yaw: 270.25,
                    pitch: -13.75,
                    is_crouched: true,
                    is_walking: true,
                    is_jumping: true,
                    is_reloading: Some(true),
                    ..PlayerState::default()
                }]);
            }
        }
        assert!(!chunk.blocks.is_empty());
        let mut out = Vec::new();
        chunk.finish(&mut out).unwrap();
        let dict_len = u32::from_le_bytes(out[..4].try_into().unwrap()) as usize;
        let data_len = u32::from_le_bytes(out[4..8].try_into().unwrap()) as usize;
        let dict: serde_json::Value = serde_json::from_slice(&out[8..8 + dict_len]).unwrap();
        assert_eq!(dict["players"].as_array().unwrap().len(), 3);
        assert_eq!(dict["players"][0]["id"], "42");
        assert_eq!(dict["players"][1]["id"], "bot/bot A");
        assert_eq!(dict["players"][2]["id"], "bot/bot B");
        assert_eq!(
            dict["inventories"][0],
            serde_json::json!([[0, "knife"], [20, "knife,glock"]])
        );
        let frames = &out[8 + dict_len..];
        assert_eq!(data_len, frames.len());
        assert_eq!(dict["rowBytes"], 38);
        let width = 6 + 3 * 38;
        assert_eq!(frames.len(), ticks as usize * width);
        for (i, row) in frames.chunks_exact(width).enumerate() {
            assert_eq!(&row[..4], &(i as i32).to_le_bytes());
            assert_eq!(&row[4..6], &3_u16.to_le_bytes());
            for (slot, player) in row[6..].chunks_exact(38).enumerate() {
                assert_eq!(player[5] & 240, 240);
                assert_eq!(&player[18..20], &(-8975_i16).to_le_bytes());
                assert_eq!(&player[36..38], &(-1375_i16).to_le_bytes());
                assert_eq!(&player[..2], &(slot as u16).to_le_bytes());
            }
        }
    }
}
