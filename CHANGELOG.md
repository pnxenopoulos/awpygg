# Changelog

## 0.4.0 — 2026-12-09

- Playback uses CatBoost round-win v2 with post-plant timing, CT movement and defuse estimates. The win probability tooltip shows all five outcomes from CatBoost round-end v2.
- Win Prob. now shows Awpy 3.6’s Damage, Trades, Flash assists, Bomb and Clock contributions for the match or either side. The Standard table and player summary use the same total.
- The graph ends at the last live estimate. A deciding kill, defuse, explosion or clock expiry uses the observed result for WPA.

## 0.3.0 — 2026-12-08

- The encounter list uses Awpy 3.5’s trade links and return-fire rules. It shows the players, kills, and trades for each fight in a round. Select a fight to see the first contact on the map.
- Players can join or leave an encounter. The contact gap is 1.5 seconds. Fire from both opponents can connect hits across a longer gap.
- An encounter can include several kills. A trade kill belongs to the same encounter as the earlier kill. Each trade kill also counts in the kill total.
- Standard stats and player summaries show attributed WPA. The Win Prob. table breaks it down into kills, damage, flash assists, bomb plants and trades for the match or either side.
- The homepage links to guides for demo analysis and player statistics, including trades, KAST, ADR, and WPA.

## 0.2.0 — 2026-12-08

- The playback slider now separates the win-probability graph from the event timeline. Event tooltips identify participants in their side colors and show who threw a grenade.
- The match header groups the map and round count under the filename. Player summaries show the copyable Steam ID directly under the name.
- Stats headers explain Trades, KAST, ADR and WPA. WPA uses round-win units throughout the viewer, so a cumulative gain of 145 percentage points displays as +1.45.

## 0.1.0 — 2026-12-08

- Open a Counter-Strike 2 demo locally and replay its rounds on an interactive radar. Awpy parses the file in the browser.
- Follow player equipment, gunfire, grenade trajectories, smoke, fire and the planted bomb. Scrub the timeline or jump to a kill, plant or detonation.
- See round outcomes, halftime and overtime scores, and each side’s buy. The CatBoost graph shows how CT and T win probability changes through the round.
- Compare player stats for the match or either side, including Win Probability Added. Click a player for their match summary and Steam ID.
