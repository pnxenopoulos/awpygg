use awpy::{Context, GameEvent, Round};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Team {
    name: Option<String>,
    score: i64,
    first_half: Option<i64>,
}

#[derive(Default, Serialize)]
pub struct Snapshot {
    // Indexed in playing-side order: T, CT. These swap between halves.
    teams: [Option<Team>; 2],
    phase: Option<i64>,
    overtime: Option<i64>,
}

impl Snapshot {
    fn read(ctx: &Context) -> Self {
        let mut snapshot = Self::default();
        for (_, entity) in ctx.entities().iter() {
            if !entity.active {
                continue;
            }
            let class = entity.class_name.as_ref();
            let Some(serializer) = ctx.serializers().get(class) else {
                continue;
            };
            let key = |field| serializer.resolve_field_key(field);
            let number = |field| key(field).map(|k| entity.get_i64(Some(k)));
            match class {
                "CCSTeam" => {
                    let side = entity.get_i64(key("m_iTeamNum"));
                    if let (2..=3, Some(score)) = (side, number("m_iScore")) {
                        snapshot.teams[(side - 2) as usize] = Some(Team {
                            name: entity
                                .get_string(key("m_szClanTeamname"))
                                .filter(|s| !s.trim().is_empty()),
                            score,
                            first_half: number("m_scoreFirstHalf"),
                        });
                    }
                }
                "CCSGameRulesProxy" => {
                    snapshot.phase = number("m_pGameRules.m_gamePhase");
                    snapshot.overtime = number("m_pGameRules.m_nOvertimePlaying");
                }
                _ => {}
            }
        }
        snapshot
    }
}

#[derive(Serialize)]
pub struct Scoreboard {
    pub samples: BTreeMap<i32, Snapshot>,
    pub match_end: Option<i32>,
    #[serde(skip)]
    pending: Vec<i32>,
}

impl Scoreboard {
    pub fn new(rounds: &[Round]) -> Self {
        let mut ticks: Vec<_> = rounds
            .iter()
            .flat_map(|r| {
                [
                    r.freeze_end_tick.or(r.start_tick).unwrap_or(r.end_tick),
                    r.end_tick,
                ]
            })
            .collect();
        ticks.sort_unstable_by(|a, b| b.cmp(a));
        ticks.dedup();
        Self {
            samples: BTreeMap::new(),
            pending: ticks,
            match_end: None,
        }
    }

    pub fn observe(&mut self, ctx: &Context, events: &[GameEvent]) {
        if let Some(end) = events.iter().rev().find(|e| e.name == "cs_win_panel_match") {
            self.match_end = Some(end.tick);
        }
        while let Some(&tick) = self.pending.last() {
            if tick > ctx.tick() {
                break;
            }
            self.samples.insert(tick, Snapshot::read(ctx));
            self.pending.pop();
        }
    }
}
