# awpy.gg

[![awpy.gg version](https://img.shields.io/github/package-json/v/pnxenopoulos/awpygg?label=version&color=ffb224&style=for-the-badge)](CHANGELOG.md)
[![Awpy Discord](https://img.shields.io/discord/868146581419999232?color=5865F2&label=Discord&logo=discord&logoColor=white&style=for-the-badge)](https://discord.gg/W34XjsSs2H)
[![Build status](https://img.shields.io/github/actions/workflow/status/pnxenopoulos/awpygg/deploy.yml?branch=main&label=build&style=for-the-badge)](https://github.com/pnxenopoulos/awpygg/actions/workflows/deploy.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg?style=for-the-badge)](LICENSE)

[awpy.gg](https://awpy.gg/) is a Counter-Strike 2 demo viewer built with [Awpy](https://github.com/pnxenopoulos/awpy). Open a `.dem` file to replay rounds, follow players on the radar, and compare player stats. Open Swings to watch the biggest changes in win probability. Export stats, WPA breakdowns and encounters to CSV.

**Your demo stays on your device.** Awpy parses the file in your browser without uploading it.

[Demo analysis guide](https://awpy.gg/guides/demo-analysis/) · [Player stats guide](https://awpy.gg/guides/player-stats/) · [Map drawing](https://awpy.gg/tools/map-drawing/) · [Win probability calculator](https://awpy.gg/tools/win-probability/)

![Round 15 of B8 vs. Vitality on Mirage, with player positions, loadouts, round events and win probability](docs/replay.png)

## Run locally

Install a current stable Rust toolchain, wasm-pack, Bun or Node.js 22+, Make and Python 3. From the repository root, run:

```sh
rustup target add wasm32-unknown-unknown
make serve
```

Open [the local viewer](http://localhost:4174). Set `PORT` to change the port. The replay check uses Bun when available and otherwise runs with Node.js. `make build` compiles the pinned Awpy Rust revision to WebAssembly and checks the replay fixture. The build writes the deployable website to `dist/`.

## Version and changelog

Use the full version in `package.json` and [CHANGELOG.md](CHANGELOG.md). For each release, add one dated entry at the top of the changelog. The build checks that the versions match. The site shows `0.3.0` as `v0.3`. It shows a nonzero patch number in full.

## Standalone tools

- **[3D map viewer](http://localhost:4174/tools/map-viewer/)** opens on Dust II. Pick a map to load its geometry. The URL keeps the selected map, for example `/tools/map-viewer/?map=de_nuke`.
- **Map drawing** lets you mark player positions, routes and grenade paths on eight CS2 maps. Download a PNG or share a link so teammates can edit a copy.
- **Win probability calculator** estimates each side’s chance of winning a round. Change the map, clock, bomb state and player loadouts to see how the odds shift. Copy a scenario link to share the full setup.

## Field of view

In **Tactical map**, click the fan icon to toggle team-colored field of view cones. **Radar** and the 3D minimap share this setting. The cones are hidden by default. They follow each live player's facing direction and narrow when the recorded camera zooms in. The radar label shows the scoped angle in degrees. The cones illustrate viewing direction and angle, so they can extend through walls and smoke.

In **3D**, follow a player in first person to see the same zoom changes, a circular scope overlay and the recorded angle. Third person and free flight keep their usual framing. Both views use the demo's camera FOV on a 4:3 reference frame and default to 90° when scope data is unavailable. Zoom changes take effect at the recorded tick, including when seeking.

## Exploring in 3D

Free flight starts above the map. Drag to look around, move with WASD, use Q/E to descend or climb and hold Shift to move faster. Shift-drag to pan and scroll to move forward or back. On touchscreens, pan with two fingers or pinch to move. Lower **Height** to cut away ceilings. Double-click a floor to move to eye height. Reset returns to the full overview.

In **Radar**, click a row in **Players** or a player marker to open that player's stats. Choose **3D** beside **Radar** to explore maps with geometry.

In **3D**, click a player in the list or on the upper-right minimap to follow them. In **Free flight**, you can also click a player's name in the scene. Names appear in team colors for living players, even through walls. Use the arrow icon beside **Radar** to enter free flight and click it again to return to the last player you followed. A white ring marks the current POV. The minimap follows that player's floor and dims players on other levels. POV uses the recorded yaw and pitch and estimates eye height from crouch state. A player who dies stays selected so you can seek back.

First person shows a small lime crosshair until the scope takes over. In both first and third person, the lower left shows the live player's HP, armor, helmet and inventory. The active item is highlighted in gold. The HUD and player list show **magazine / reserve** for the active item when recorded. The reserve uses the demo's own units, which can be spare magazines. Older replay files show only the equipment they recorded.

The viewer uses WebGPU with a WebGL 2 fallback. It renders the same simplified Awpy visibility mesh used for plant support, with custom lighting, shadows and animated figures. WebGPU draws approximate smoke, flames, bursts and a pulsing light at the planted bomb. These effects use recorded lifetimes, positions and fire cells. In first person, **Flash fade** uses the selected player's recorded blind durations. It starts off if your system requests reduced motion. WebGL 2 supports the fade and lightweight figures only.

The geometry omits visual details such as moving doors. Smoke uses layered particles and can extend through walls. The viewer cannot establish exactly what was visible in CS2. Switching cameras and rendering effects has no impact on statistics.

`make build` runs `scripts/check-map-viewer.mjs` against the packaged meshes. For a browser check, open Dust II, lower the height, enter free flight, switch to another map, then open a local demo and check POV while scrubbing the timeline.

### Dust II with local CS2 assets

With CS2 installed, the .NET 10 SDK and the build tools above, run `make serve-cs2`. The default path is Steam's Windows installation mounted in WSL. For a different Steam library, set the directory containing `pak01_dir.vpk` and `maps/de_dust2.vpk`.

```sh
make serve-cs2 CS2_DIR="/path/to/Counter-Strike Global Offensive/game/csgo"
```

Open [local Dust II](http://127.0.0.1:4184/tools/map-viewer/) or choose **3D** in a [local Dust II replay](http://127.0.0.1:4184/). Set `CS2_PORT` to change the port. The browser needs WebGPU and BC texture compression for **Local CS2**. The lightweight mesh stays visible while the scene loads.

The viewer loads the local materials and baked lighting automatically. The standalone viewer's **Fly to** menu jumps to [A site](http://127.0.0.1:4184/tools/map-viewer/?map=de_dust2#a-site), [B site](http://127.0.0.1:4184/tools/map-viewer/?map=de_dust2#b-site) or [Mid](http://127.0.0.1:4184/tools/map-viewer/?map=de_dust2#mid). Other maps and unsupported browsers use the lightweight mesh.

The loopback server reads the installed packages with [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat). It holds about 690 MiB of scene data in memory and sends it to the local browser on each load. Allow additional memory for the GPU and replay. The server serves only the built site and that scene. The static build and Git contain no extracted CS2 scene data. Stop the server with Ctrl+C. Run `make check-cs2` in a second terminal to verify the local scene and its buffers.

The renderer reads the static world, material textures up to 1024 pixels per side, the HDR sky, full-resolution baked lightmaps, directional irradiance, sun shadows and light probes. It targets Dust II lighting format 8.2. Material blending, probe selection, reflections, exposure and tone mapping are approximations. Moving objects and effects can differ from CS2. Picking and statistics still use Awpy geometry.

### Local players, equipment and animations

Open a demo on the [local CS2 server](http://127.0.0.1:4184/) and choose **3D**. With WebGPU and BC compression, **CS2 players** turns on automatically when the models finish loading. Click a name to see the player's arms and active item. Check **Third person** to follow that player from behind. The camera returns to first person when a wall leaves too little room. Uncheck **CS2 players** to compare with the lightweight figures.

Player models work on all supported 3D replay maps. The first 3D replay request loads about 181 MiB of additional data from the local installation, including both team rigs, first-person gloves and sleeves, equipment models, textures and animation clips. Dust II supplies baked lighting for the players when the local scene is available. Other maps use the viewer's simulated sunlight.

The viewer uses Phoenix for T and SAS for CT, with stock equipment finishes. It samples the installed clips at demo time. Movement, stance and view angles drive third-person poses. Item switches, shot events, reload flags, observed grenade flights and plant events drive first-person animations. The renderer attaches the equipment to the player, follows airborne utility and places the bomb at the recorded plant position. A dropped bomb stays at the recorded drop position until the next pickup.

Awpy's frames omit the full animation graph and individual cosmetics. Some items share clips. Sway, firing effects, transitions, throw timing and missing plant starts are estimated. Ragdolls, interactive smoke and exact client camera settings are omitted. Older replay data may lack reload, thrower or flash information.

## GitHub Pages

The workflow builds the WASM package, verifies the replay fixture, and deploys `dist/` on a push to `main` or a manual run. When enabling hosting, choose **GitHub Actions** in the repository's Pages settings, set the custom domain to `awpy.gg`, and point its DNS at GitHub Pages. The site includes a matching `CNAME` and uses relative asset URLs for both project and custom-domain hosting.
