# Changelog

## 0.7.0 — 2026-12-14

- Swings now lists every kill and bomb plant. Choose a player to review their kills, deaths and plants together or filter by event and round. All events also includes damage and round endings.
- Watch an event even when the model has no estimate. Returning to Swings keeps your filters and scroll position.
- The viewer now loads matching versions of its scripts, styles and parser so a cached script from an earlier release cannot leave new tabs unresponsive.

## 0.6.0 — 2026-12-14

- Open Swings to see the ten largest gains in win probability across the match or in one round. Watch starts playback up to three seconds before the event.
- Export the Standard or Win Prob. table to CSV with the selected side and sort order. Export encounters for all rounds at the selected scale.
- Copy a link from the win probability calculator to share an editable scenario with the map, clocks, bomb state, defuse progress and all ten player loadouts.
- The viewer streams demo bytes into WebAssembly, reuses player snapshots and bomb observations, and loads the models while parsing. The loading bar shows each stage and the roster skips unchanged updates during playback.

## 0.5.0 — 2026-12-11

- Each round opens on its first recorded live tick. Use Show freeze time to bring the buy phase back into the event timeline, playback slider and win probability graph. Player rows show stowed primary and secondary weapons before the grenades, with the active item beside the player’s name.
- Encounters now use Awpy 3.7. Choose Exchanges for individual fights, Skirmishes (the default) for nearby exchanges involving a common player, or Episodes for a wider sequence of fights. Nonlethal grenade damage can attach to one nearby fight.
- Replay odds, player Win Probability Added (WPA) and the new calculator use GLM round-win v1.0.0. The model switches at the bomb plant and accounts for progress on a feasible defuse. The replay tooltip uses CatBoost round-end v2 to split each side’s win chance across possible round endings. The demo analysis and player stats guides explain the changes.
- The homepage now links to two standalone tools. Map drawing and the win probability calculator share a two-row image picker for Ancient, Anubis, Cache, Dust II, Inferno, Mirage, Nuke and Train. All eight are drawable. Train is dimmed in the calculator until the model supports it.
- In Map drawing, sketch with a pen, arrows or circles, or drag CT, T and grenade icons onto the radar. Nuke and Train have upper and lower floors. Draw from a throw to its landing spot to add a line and a matching grenade icon. HE is green, smoke gray, flash yellow, fire red and decoy purple.
- Undo or redo drawing edits, download a 1024 × 1024 PNG, or copy an image link that includes the map, floor, paths and markers. Anyone with the link can download the image or edit a copy.
- In the win probability calculator, switch CT and T independently between Eco, Half buy and Full buy. Customize each of the ten players with HP and armor sliders, helmets, CT defuse kits, grenades and both weapon slots. The weapon picker shows game icons in order of observed use for that side. Grenade counts allow two flashes and one of each other type.
- Toggle the bomb state to switch between the 1:55 round clock and the 0:40 bomb timer. Each clock remembers its setting. After a plant, choose the bombsite and the defusing player to model a five- or ten-second defuse. Tooltips explain invalid scenarios.
- The build checks replay odds, player WPA and all three encounter scales against reference data. It also checks calculator scenarios, player loadouts and shared drawings.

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
