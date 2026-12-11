# awpy.gg

Awpy.gg is a web-based Counter-Strike 2 demo / replay file viewer built with Awpy. This repository is the source for [awpy.gg](https://awpy.gg). Open a local `.dem` to explore a match. Choose a round on the left, follow players on the radar, and inspect health, armor, helmets, held weapons, grenade counts and money on the right. The timeline steps through recorded ticks and marks kills, bomb events and grenade detonations.

## Run locally

Install a current stable Rust toolchain, wasm-pack, Bun or Node.js 22+, Make and Python 3. From the repository root, run:

```sh
rustup target add wasm32-unknown-unknown
make serve
```

Open [the local viewer](http://localhost:4174). Set `PORT` to change the port. The replay check uses Bun when available and otherwise runs with Node.js. `make build` compiles the pinned Awpy Rust revision to WebAssembly and checks the replay fixture. The build writes the deployable website to `dist/`.

## Version and changelog

Use the full version in `package.json` and [CHANGELOG.md](CHANGELOG.md). For each release, add one dated entry at the top of the changelog. The build checks that the versions match. The site shows `0.3.0` as `v0.3`. It shows a nonzero patch number in full.

## Controls

- Choose or drop an uncompressed `.dem` on the index page. Click **awpy.gg** to return to the index. **Open demo** also works during playback. The loading dialog shows the selected filename and parsing progress.
- The round list groups regulation and overtime halves, shows the halftime score and keeps the running score in the same team order as the match header. The rightmost icon identifies how each round ended. Each round opens on its first recorded live tick. Select **Show freeze time** to include the buy phase in the timeline.
- **Encounters** opens with Awpy 3.7 skirmishes. Choose Exchanges to inspect individual fights or Episodes to review nearby skirmishes together. Each row shows the players on each side and the outcome. Select a row to pause the map at the first contact.
- Each side’s roster shows its round buy beside the live player count. Awpy’s equipment-value bands are **Eco** below $5,000, **Half buy** from $5,000 to under $20,000, and **Full buy** from $20,000. The label uses the recorded equipment at freeze end and stays fixed during playback. Regulation pistol rounds are marked **Pistol**.
- Use **Space** to play or pause and **← / →** to step one recorded tick. Hover or focus an event marker to see who was involved, or click it to seek. Numbered groups open a list of nearby events. Blue shading marks freeze time and red shading follows the planted bomb until defuse or round end.
- The graph above the slider shows CT win probability in blue and T in gold. Click or drag the graph to seek. The readout follows the latest sample at or before the current tick. Sampling starts at freeze end and runs every second, at kills, bomb plants and defuse transitions. The last prediction uses a live tick. Playback ends at the decision and the readout names the winner. Knife rounds and unsupported outcomes have no estimate.
- Open **Stats** for sortable player statistics grouped by team. **Match totals** is the default. Select **CT** or **T** to see performance in recorded rounds played on that side. Trades count kills that avenge a teammate within Awpy’s 5.25-second trade window. Multikills are broken out into 2K, 3K, 4K and 5K+ rounds. Switching back to **Demo** restores the selected round and tick.
- Select a player on the map or roster to view their Steam ID, kills, deaths, assists, ADR, KAST and WPA across the recorded match. Click the Steam ID to copy it. **All players** returns to live equipment. The active item appears beside the player’s name and their stowed guns appear before their grenades. Awpy excludes knife rounds from these statistics. Names and held items appear on the radar at every tick. Scroll over the radar to zoom around the pointer, or use the + and − buttons. Drag a zoomed map to pan. Multi-level maps have a floor selector.

## Standalone tools

- **Map drawing** offers eight radar maps, including both floors on Nuke and Train. Drag from a throw to its landing spot to draw a color-coded grenade path with the game icon at its endpoint. You can also draw freehand, add arrows and circles, or place CT, T and grenade markers. Export a 1024 × 1024 PNG or copy an image-view link. The map, floor, strokes and marker positions travel in the URL fragment. Recipients can download the image or edit a copy.
- **Win probability calculator** runs the viewer’s GLM round-win v1 model on a hypothetical round. Each side starts on Full buy. Choose Eco, Half buy or Full buy independently for CT and T, then customize individual players. Switching buys preserves player HP. Drag the HP and armor sliders, click grenades to cycle their counts, or open a weapon slot to choose an item. Weapon choices are ordered by how often each side carried them at freeze end in a sample of 372 rounds across 18 demos. Set the map, clock, bomb and defuse state, and the HP, armor and inventory for each of the ten players. Set HP to zero to eliminate a player. Pick a living CT for an active defuse. Their kit determines the defuse duration. Distances and movement use the model’s missing-value encoding.

## Replay data

The **Standard** table and player summary show Awpy 3.7’s attributed WPA. The **Win Prob.** table breaks the same signed total into damage (including non-trade kills), trades, flash assists, bomb events and clock expiry. Both tables support match, CT and T totals in round-win units. Plants share credit with helpers and CT defenders, defuses use both complete rosters, and explosions and clock expiries use surviving players. Deciding events use the recorded result. Team-only shares stay outside player totals.

The Pages build prepares Awpy’s navigation and visibility data from awpy-data build 2000952. The worker fetches only the opened map’s assets from the site to check walkable distances and visible cover before a plant. Demo data stays in the browser. On maps without these assets, the planter receives any unsupported share.

A module worker reads the selected file, passes the bytes to `awpy::Parser::from_bytes`, indexes completed rounds and events, and packs the recorded player snapshots into a transferable buffer. The main thread indexes the frames and decodes the current tick on demand. Replacing or canceling a parse releases the worker. All demo processing happens in the browser.

The replay, player WPA and calculator use GLM round-win v1.0.0. The browser scores the published `model.json` directly, switching fits at the plant. The post-plant fit measures progress on a feasible defuse and supplies a median distance when the nearest T position is unknown. A feasible active defuse with all five Ts dead uses the release’s calibrated CT win probability. The replay tooltip uses CatBoost round-end v2.0.0 to divide each side’s GLM probability among its possible outcomes. [GLM release and manifest](https://github.com/pnxenopoulos/cs2-win-prob/releases/tag/model%2Fglm-round-win%2Fv1.0.0)

To refresh the pinned assets, download the GLM release file and export the round-end trees in the model project’s CatBoost environment. The replay checks verify the GLM file against the SHA-256 from its release manifest.

```sh
curl -fL https://github.com/pnxenopoulos/cs2-win-prob/releases/download/model%2Fglm-round-win%2Fv1.0.0/model.json -o site/assets/models/glm-round-win-v1.json
python scripts/export-win-model.py ../cs2-win-prob/artifacts/model/catboost-round-end/v2.0.0 site/assets/models/catboost-round-end-v2.json
```

The radar follows each observed grenade trajectory and draws a short trail behind its current position. A muzzle flash marks a recorded gunshot for 0.10 seconds of replay time. Detonation rings last 0.45 seconds. Smoke markers use the recorded cloud center and lifetime with an approximate radius. Fire markers follow the recorded burning cells, using the inferno origin when a demo lacks cell positions. A C4 marker follows the planted interval, using the device’s recorded position or the plant event location when its position is unavailable. Floor selection applies to players, utility and C4.

The replay checks compare a B8–Vitality Mirage recording with Awpy 3.7. The reference files contain encounter boundaries and participants from `encounters.find` at each scale, probabilities from the release’s `predict_glm` on Awpy snapshots, and player shares from Awpy’s `wpa_events` using that scorer. To regenerate the browser inputs, pass the original demo and the directory containing its build 2000952 `.nav` and `.mesh` files.

```sh
cargo run --release --locked --manifest-path wasm/Cargo.toml --example export -- /path/to/b8-vs-vitality-m1-mirage.dem scripts/fixtures/mirage /path/to/spatial
gzip -nf9 scripts/fixtures/mirage/frames.bin
```

The viewer includes 17 calibrated CS2 maps. Custom maps use player world coordinates on a grid. Valve's faction emblems, equipment silhouettes, map badges and scenery were extracted with Source 2 Viewer CLI. The radar images and transforms come from Awpy's map data. See [asset sources and extraction commands](scripts/ASSETS.md).

## GitHub Pages

The workflow builds the WASM package, verifies the replay fixture, and deploys `dist/` on a push to `main` or a manual run. When enabling hosting, choose **GitHub Actions** in the repository's Pages settings, set the custom domain to `awpy.gg`, and point its DNS at GitHub Pages. The site includes a matching `CNAME` and uses relative asset URLs for both project and custom-domain hosting.
