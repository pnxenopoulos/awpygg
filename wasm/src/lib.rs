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

use awpy::{EventDatasetSelection, Parser, PlayerState};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Demo {
    parser: Parser,
    first: i32,
    last: i32,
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
            parser,
            first: 0,
            last: 0,
        })
    }

    pub fn map_name(&self) -> Result<String, String> {
        Ok(self
            .parser
            .file_header()
            .map_err(|e| e.to_string())?
            .map_name
            .unwrap_or_default())
    }

    pub fn index(&mut self) -> Result<String, String> {
        self.index_with_map(&[], &[])
    }

    pub fn index_with_map(&mut self, nav: &[u8], mesh: &[u8]) -> Result<String, String> {
        let header = self.parser.file_header().map_err(|e| e.to_string())?;
        let interval = self
            .parser
            .parse_init()
            .map_err(|e| e.to_string())?
            .tick_interval();
        let inputs = self
            .parser
            .player_stats_inputs_selected(
                None,
                EventDatasetSelection {
                    bomb: true,
                    ..Default::default()
                },
            )
            .map_err(|e| e.to_string())?;
        let bounded =
            postplant::live_rounds(&self.parser, inputs.rounds(), &inputs.event_datasets().bomb)?;
        let rounds = bounded.as_slice();
        let first = rounds
            .first()
            .ok_or("This recording contains no completed rounds.")?;
        self.first = first
            .start_tick
            .or(first.freeze_end_tick)
            .unwrap_or(0)
            .max(0);
        self.last = rounds.last().unwrap().end_tick;
        let mut events = Vec::new();
        let data = inputs.event_datasets();
        let support = plant_credit::support(&self.parser, data, rounds, nav, mesh)?;
        let assists =
            awpy::stats::kill_assists(&data.kills, &data.blinds, rounds, self.parser.tickrate());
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
        for bomb in &inputs.event_datasets().bomb {
            if matches!(bomb.event.as_str(), "finish_plant" | "defuse") {
                events.push(
                    serde_json::json!({"tick":bomb.tick, "kind":bomb.event, "actor":bomb.name, "actor_id":bomb.steamid.filter(|id| *id!=0).map(|id|id.to_string()),
                        "mixed_combat":data.kills.iter().any(|e|e.tick==bomb.tick) || data.damages.iter().any(|e|e.tick==bomb.tick),
                        "support":support.get(&bomb.tick), "site":bomb.bombsite, "x":bomb.x, "y":bomb.y, "z":bomb.z}),
                );
            }
        }
        let round_stats =
            player_stats::by_round(inputs.event_datasets(), rounds, self.parser.tickrate());
        let clans: HashMap<_, _> = inputs
            .players()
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
        let mut scoreboard = scoreboard::Scoreboard::new(inputs.rounds());
        report_progress("utility", 0);
        let effects = effects::collect(
            &self.parser,
            &inputs.event_datasets().shots,
            &mut scoreboard,
        )
        .map_err(|e| e.to_string())?;
        serde_json::to_string(&ReplayIndex {
            version: 12,
            postplant: postplant::collect(&self.parser, rounds, &data.bomb, nav)?,
            map: header.map_name,
            rate: interval.recip(),
            rounds: inputs.rounds(),
            decision_ticks: rounds
                .iter()
                .zip(inputs.rounds())
                .filter(|(r, original)| r.end_tick < original.end_tick)
                .map(|(r, _)| (r.round_num, r.end_tick))
                .collect(),
            clans,
            round_stats,
            attack_ticks: player_stats::attack_ticks(inputs.event_datasets()),
            events,
            effects,
            scoreboard,
        })
        .map_err(|e| e.to_string())
    }

    /// Pack every recorded tick in the match into transferable bytes.
    pub fn frames(&self) -> Result<Vec<u8>, String> {
        let chunks = self
            .parser
            .snapshots_query_chunks::<Chunk>(None, &HashSet::new(), self.first, self.last)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for chunk in chunks {
            chunk.finish(&mut out)?;
        }
        if out.is_empty() {
            return Err("No player positions found.".into());
        }
        Ok(out)
    }
}

// Each chunk carries its own dictionary followed by binary tick records.
// The browser indexes the records in place and only expands the visible tick.
#[derive(Default)]
struct Chunk {
    players: Vec<Player>,
    ids: HashMap<String, u16>,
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
        let dict = serde_json::to_vec(
            &serde_json::json!({"rowBytes":36,"players":self.players,"weapons":self.weapons}),
        )
        .map_err(|e| e.to_string())?;
        out.extend((dict.len() as u32).to_le_bytes());
        out.extend((self.bytes.len() as u32).to_le_bytes());
        out.extend(dict);
        out.append(&mut self.bytes);
        Ok(())
    }
}

impl Extend<PlayerState> for Chunk {
    fn extend<I: IntoIterator<Item = PlayerState>>(&mut self, states: I) {
        for s in states {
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
                self.tick = Some(s.tick);
                self.bytes.extend(s.tick.to_le_bytes());
                self.count_pos = self.bytes.len();
                self.bytes.extend([0, 0]);
                self.count = 0;
            }
            let id = identity(s.steamid, &name);
            let slot = *self.ids.entry(id.clone()).or_insert_with(|| {
                let slot = self.players.len() as u16;
                self.players.push(Player { id, name });
                slot
            });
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
                    | (u8::from(s.is_defusing) << 3),
            );
            // Retain the snapshot precision for the model's 3D bomb distances.
            for axis in [s.x, s.y, s.z] {
                self.bytes
                    .extend(axis.unwrap_or(i32::MIN as f32).to_le_bytes());
            }
            self.bytes.extend((s.yaw.round() as i16).to_le_bytes());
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
            self.count += 1;
        }
    }
}
