# awpy.gg

[![awpy.gg version](https://img.shields.io/github/package-json/v/pnxenopoulos/awpygg?label=version&color=ffb224&style=for-the-badge)](CHANGELOG.md)
[![Awpy Discord](https://img.shields.io/discord/868146581419999232?color=5865F2&label=Discord&logo=discord&logoColor=white&style=for-the-badge)](https://discord.gg/W34XjsSs2H)
[![Build status](https://img.shields.io/github/actions/workflow/status/pnxenopoulos/awpygg/deploy.yml?branch=main&label=build&style=for-the-badge)](https://github.com/pnxenopoulos/awpygg/actions/workflows/deploy.yml)

Awpy.gg is a browser-based Counter-Strike 2 demo viewer built with [Awpy](https://github.com/pnxenopoulos/awpy). This repository is the source for [awpy.gg](https://awpy.gg). Open a local `.dem` to explore a match. Choose a round on the left, follow players on the radar, and inspect health, armor, helmets, held weapons, grenade counts and money on the right. The timeline steps through recorded ticks and marks kills, bomb events and grenade detonations.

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

- **Map drawing** offers eight radar maps, including both floors on Nuke and Train. Drag from a throw to its landing spot to draw a color-coded grenade path with the game icon at its endpoint. You can also draw freehand, add arrows and circles, or place CT, T and grenade markers. Export a 1024 × 1024 PNG or copy an image-view link. The map, floor, strokes and marker positions travel in the URL fragment. Recipients can download the image or edit a copy.
- **Win probability calculator** runs the viewer’s GLM round-win v1 model on a hypothetical round. Each side starts on Full buy. Choose Eco, Half buy or Full buy independently for CT and T, then customize individual players. Switching buys preserves player HP. Drag the HP and armor sliders, click grenades to cycle their counts, or open a weapon slot to choose an item. Weapon choices are ordered by how often each side carried them at freeze end in a sample of 372 rounds across 18 demos. Set the map, clock, bomb and defuse state, and the HP, armor and inventory for each of the ten players. Set HP to zero to eliminate a player. Pick a living CT for an active defuse. Their kit determines the defuse duration. Distances and movement use the model’s missing-value encoding.

## GitHub Pages

The workflow builds the WASM package, verifies the replay fixture, and deploys `dist/` on a push to `main` or a manual run. When enabling hosting, choose **GitHub Actions** in the repository's Pages settings, set the custom domain to `awpy.gg`, and point its DNS at GitHub Pages. The site includes a matching `CNAME` and uses relative asset URLs for both project and custom-domain hosting.
