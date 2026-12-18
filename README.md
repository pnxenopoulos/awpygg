# awpy.gg

[![awpy.gg version](https://img.shields.io/github/package-json/v/pnxenopoulos/awpygg?label=version&color=ffb224&style=for-the-badge)](CHANGELOG.md)
[![Awpy Discord](https://img.shields.io/discord/868146581419999232?color=5865F2&label=Discord&logo=discord&logoColor=white&style=for-the-badge)](https://discord.gg/W34XjsSs2H)
[![Build status](https://img.shields.io/github/actions/workflow/status/pnxenopoulos/awpygg/deploy.yml?branch=main&label=build&style=for-the-badge)](https://github.com/pnxenopoulos/awpygg/actions/workflows/deploy.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg?style=for-the-badge)](LICENSE)

[awpy.gg](https://awpy.gg/) is a Counter-Strike 2 demo viewer built with [Awpy](https://github.com/pnxenopoulos/awpy). Open a `.dem` file to replay rounds, follow players on the radar, and compare player stats. Open Swings to watch the biggest changes in win probability. Export stats, WPA breakdowns and encounters to CSV.

**Your demo stays on your device.** Awpy parses the file in your browser without uploading it.

[Demo analysis guide](https://awpy.gg/guides/demo-analysis/) · [Player stats guide](https://awpy.gg/guides/player-stats/) · [Map drawing](https://awpy.gg/tools/map-drawing/) · [Win probability calculator](https://awpy.gg/tools/win-probability/)

![Round 15 on Mirage with sample player names, loadouts, round events and win probability](docs/replay.png)

## Run locally

Install a current stable Rust toolchain, wasm-pack, Bun or Node.js 22+, Make and Python 3.10 or newer. Run these commands from the repository root.

```sh
rustup target add wasm32-unknown-unknown
make serve
```

Open [the local viewer](http://localhost:4174). Set `PORT` to change the port. The replay check uses Bun when available and otherwise runs with Node.js. `make build` compiles the pinned Awpy Rust revision to WebAssembly and checks the replay fixture. The build writes the deployable website to `dist/`.

### Privacy and test data

The viewer reads the demo locally. It requests map data by map name and checks the detailed 3D catalog when you open a supported 3D view. The browser can cache those assets. Player names, Steam IDs and the demo filename stay in the viewer. Check exported CSVs and screenshots for identifying information before sharing them.

The Mirage fixture in `scripts/fixtures/` uses synthetic team names, player names and IDs. Its frame dictionaries and JSON references must use the same replacements. Keep raw demos, unmodified exports and local configuration outside `site/`. Use synthetic names in public screenshots.

The Pages build remaps Rust source paths and copies only runtime assets. It needs no R2 credentials. Keep upload credentials in your local shell and use only a public, unsigned URL for `AWPY_PACK_MANIFEST`.

## Version and changelog

Use the full version in `package.json` and [CHANGELOG.md](CHANGELOG.md). For each release, add one dated entry at the top of the changelog. The build checks that the versions match. The site shows `0.3.0` as `v0.3`. It shows a nonzero patch number in full.

## Standalone tools

- **Map drawing** lets you mark player positions, routes and grenade paths on eight CS2 maps. Download a PNG or share a link so teammates can edit a copy.
- **Win probability calculator** estimates each side’s chance of winning a round. Change the map, clock, bomb state and player loadouts to see how the odds shift. Copy a scenario link to share the full setup.

## Field of view

In **Tactical map**, click the fan icon to toggle team-colored field of view cones. **Radar** and the 3D minimap share this setting. The cones are hidden by default. They follow each live player's facing direction and narrow when the recorded camera zooms in. The radar label shows the scoped angle in degrees. The cones illustrate viewing direction and angle, so they can extend through walls and smoke.

In **3D**, follow a player in first person to see the same zoom changes, a circular scope overlay and the recorded angle. Free flight keeps its usual framing. Both views use the demo's camera FOV on a 4:3 reference frame and default to 90° when scope data is unavailable. Zoom changes take effect at the recorded tick, including when seeking.

## Exploring in 3D

Open a demo and choose **3D** in **Tactical map**. Supported maps are Ancient, Anubis, Cache, Cbble, Dust II, Inferno, Mirage, Nuke, Overpass, Train and Vertigo. Other maps keep the 2D replay. Without spatial data, some plant support calculations are unavailable and the planter receives unassigned credit.

On awpy.gg, the basic view opens immediately. Browsers with WebGPU and BC texture compression can also load detailed maps and animated models. The download prompt shows the size of each missing file. Choose **Download** to follow the transfer and preparation progress, or **Use basic 3D** to skip it. You can cancel a transfer or choose **Load detailed 3D** later. The browser verifies cached files before reuse and skips the prompt when both packs are available.

Free flight starts above the map. Drag to look around, move with WASD, use Q/E to descend or climb and hold Shift to move faster. Shift-drag to pan and scroll to move forward or back. On touchscreens, pan with two fingers or pinch to move. Lower **Height** to cut away ceilings. Double-click a floor to move to eye height. Reset returns to the full overview.

In **Radar**, click a row in **Players** or a player marker to open that player's stats. Choose **3D** beside **Radar** to explore maps with geometry.

In **3D**, click a player in the list or on the upper-right minimap to follow them. In **Free flight**, you can also click a player's name in the scene. Names appear in team colors for living players, even through walls. Use the arrow icon beside **Radar** to enter free flight and click it again to return to the last player you followed. A white ring marks the current POV. The minimap follows that player's floor and dims players on other levels. POV uses the recorded yaw and pitch and estimates eye height from crouch state. A player who dies stays selected so you can seek back.

First person shows a small lime crosshair until the scope takes over. The lower left shows the live player's HP, armor, helmet and inventory. The active item is highlighted in gold. The HUD and player list show **magazine / reserve** for the active item when recorded. The reserve uses the demo's own units, which can be spare magazines. Older replay files show only the equipment they recorded.

The viewer uses WebGPU with a WebGL 2 fallback. Basic 3D renders the same Awpy visibility mesh used for plant support, with custom lighting, shadows and animated figures. Detailed 3D adds the textured world, baked lighting, player models and equipment. WebGPU draws approximate smoke, flames, bursts and a pulsing light at the planted bomb. These effects use recorded lifetimes, positions and fire cells. In first person, flashes fade automatically using the selected player's recorded blind durations. The viewer skips the flash overlay when your system requests reduced motion. WebGL 2 supports the fade and lightweight figures only.

Both views use static map geometry. Moving doors can differ from the recording. Smoke uses layered particles and can extend through walls. The viewer cannot establish exactly what was visible in CS2. Switching cameras and rendering effects has no impact on statistics.

`make build` checks all eleven maps. To test the viewer, open a Dust II demo, switch to 3D, lower the height, click a player and scrub the timeline. Open another demo to check that the map and camera reset.

### Detailed 3D packs

The [AWPACK build guide](scripts/awpack/README.md) covers exporting one map or all eleven, verifying the files and uploading them to R2. To build Dust II and the shared player, weapon and animation pack from a local CS2 installation, run

```sh
make packs MAP=de_dust2
make serve-packs MAP=de_dust2
```

Open [the pack preview](http://127.0.0.1:4185/) and select **3D** in a Dust II demo. The exporter requires the .NET 10 SDK and Python 3.10 or newer. Use `CS2_DIR` to change the Steam path, `PACK_DIR` for a directory of existing packs or `PACK_PORT` to change the port. See the [hosted pack instructions](scripts/awpack/README.md#preview-existing-packs) to use a published manifest without a game installation.

Dust II is 161.73 MiB and the shared player pack is 79.19 MiB. The browser caches compressed files by digest when storage permits, so opening a second map only requires its map pack. Clearing site data or storage eviction can cause another prompt. The packs target 512 px materials and 4096 px irradiance, preserve direct shadows and retain the exported animation samples losslessly. Picking and game statistics still use Awpy spatial data.

### Dust II with local CS2 assets

With CS2 installed, the .NET 10 SDK and the build tools above, run `make serve-cs2`. The default path is Steam's Windows installation mounted in WSL. For a different Steam library, set the directory containing `pak01_dir.vpk` and `maps/de_dust2.vpk`.

```sh
make serve-cs2 CS2_DIR="/path/to/Counter-Strike Global Offensive/game/csgo"
```

Open a Dust II demo on the [local CS2 server](http://127.0.0.1:4184/) and choose **3D**. Set `CS2_PORT` to change the port. With WebGPU and BC texture compression, the viewer loads local materials and baked lighting automatically. The lightweight mesh stays visible while the scene loads. Other maps and unsupported browsers use the lightweight mesh.

The loopback server reads the installed packages with [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat). It holds about 690 MiB of scene data in memory and sends it to the local browser on each load. Allow additional memory for the GPU and replay. It serves the built site, local scene and player assets. The static build and Git contain no extracted CS2 scene data. Stop the server with Ctrl+C. Run `make check-cs2` in a second terminal to verify the local scene and its buffers.

The renderer reads the static world, material textures up to 1024 pixels per side, the HDR sky, full-resolution baked lightmaps, directional irradiance, sun shadows and light probes. It targets Dust II lighting format 8.2. Material blending, probe selection, reflections, exposure and tone mapping are approximations. Moving objects and effects can differ from CS2. Picking and statistics still use Awpy geometry.

### Local players, equipment and animations

Open a demo on the [local CS2 server](http://127.0.0.1:4184/) and choose **3D**. With WebGPU and BC compression, the viewer loads the installed CS2 player models automatically. It uses lightweight figures while the models load or if they're unavailable. Click a name to follow that player in first person and see their arms and active item.

Player models work on all supported 3D replay maps. The first 3D replay request loads about 181 MiB of additional data from the local installation, including both team rigs, first-person gloves and sleeves, equipment models, textures and animation clips. Dust II supplies baked lighting for the players when the local scene is available. Other maps use the viewer's simulated sunlight.

The viewer uses Phoenix for T and SAS for CT, with stock equipment finishes. It samples the installed clips at demo time. Movement, stance and view angles drive third-person poses. Item switches, shot events, reload flags, observed grenade flights and plant events drive first-person animations. The renderer attaches the equipment to the player, follows airborne utility and places the bomb at the recorded plant position. A dropped bomb stays at the recorded drop position until the next pickup.

Awpy's frames omit the full animation graph and individual cosmetics. Some items share clips. Sway, firing effects, transitions, throw timing and missing plant starts are estimated. Ragdolls, interactive smoke and exact client camera settings are omitted. Older replay data may lack reload, thrower or flash information.

## GitHub Pages

The workflow builds the WASM package, verifies the replay fixture, and deploys `dist/` on a push to `main` or a manual run. When enabling hosting, choose **GitHub Actions** in the repository's Pages settings, set the custom domain to `awpy.gg`, and point its DNS at GitHub Pages. The site includes a matching `CNAME` and uses relative asset URLs for both project and custom-domain hosting.

### Replay map delivery

- **Build.** `scripts/build-spatial.py` reads two pinned [Awpy data](https://github.com/pnxenopoulos/awpy-data) archives. Actions caches the archives outside `dist/` and the build checks their SHA-256 digests even on cache hits. Only the eleven selected navigation files and visibility meshes ship. The packer groups vertex bytes by position, delta-encodes triangle indices and gzip-compresses each file. The build decodes every file with the browser decoder and verifies the original SHA-256.
- **First visit.** Opening the homepage loads no map binaries. When a demo opens, the worker requests its map's two files for plant support and win probability. It passes the decoded mesh to the viewer by transferring the buffer. Selecting **3D** loads the renderer scripts and styles and reuses that mesh. Supported browsers then request the detailed asset manifest. Demos stay in the browser.
- **Repeat visits.** Each binary has a URL containing the format version and a hash of its original bytes. Changing the site or a different map leaves that URL alone. The worker keeps compressed public map files in the browser's [Cache Storage](https://developer.mozilla.org/en-US/docs/Web/API/Cache), verifies each read and replaces damaged or outdated entries. Clearing site data, storage eviction or disabled storage can cause another download. The cache contains no demos or personal data.
- **Budget.** The Actions summary lists the compressed size of each map. The build checks limits of 4 MiB per map and 24 MiB for all map binaries combined. To update the source data, change the release and both archive digests in `scripts/build-spatial.py`. For an incompatible encoding change, bump the binary format prefix in the packer, loader and build check together.

The eleven maps currently total 20.83 MiB. Cold downloads range from 0.54 MiB for Vertigo to 3.52 MiB for Inferno. The entire static artifact is about 30 MiB. [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) include a 1 GB site limit and a soft 100 GB monthly bandwidth limit. Include the rest of the site when estimating traffic.

### Hosting detailed packs

The [Pages workflow](.github/workflows/deploy.yml) defaults to [the v1 manifest for CS2 build 2000955](https://assets.awpy.gg/v1/2000955/manifest.json). Only the URL is embedded in the site. The packs stay out of `dist/`. Local builds use basic 3D unless you supply `AWPY_PACK_MANIFEST` or use a preview server. See [testing live R2 downloads](scripts/awpack/README.md#test-live-r2-downloads) for a browser check before deploying.

To switch builds, run `make packs MAP=all` and follow the [R2 upload instructions](scripts/awpack/README.md#upload-to-r2). Set the Actions repository variable `AWPY_PACK_MANIFEST` to the new manifest URL and redeploy, or update the workflow default. Serve the binary files unchanged and enable CORS for `https://awpy.gg`. Keep the previous directory available for cached deployments.

awpy.gg is an independent community project with no affiliation with Valve. Valve retains all rights to its game content.
