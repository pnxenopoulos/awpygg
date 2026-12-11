# CS2 artwork

Counter-Strike 2 artwork and trademarks belong to Valve. The equipment silhouettes, faction emblems and map badges in `site/assets/game` come from the game's Panorama resources in `game/csgo/pak01_dir.vpk`. This snapshot uses CS2 ClientVersion 2000951 and Source 2 Viewer CLI 21.2.7894. The file `equipment/incendiary.svg` is Valve's `incgrenade` icon under Awpy's event name.

Equipment filenames preserve Valve's weapon names, including the default knives, bayonet and individually modeled knife variants. Awpy also recognizes the legacy item `knife_ghost`, for which this game build has no Panorama image.

The radar PNGs and their coordinate transforms come from the same Awpy data build, CS2 ClientVersion 2000950. Awpy extracts the images from Valve's overhead map textures and reads the transforms from each map's overview file. Each radar spans 1024 × 1024 pixels. The four maps with a lower radar are Baggage, Nuke, Train and Vertigo. [Awpy data pipeline](https://github.com/pnxenopoulos/awpy-data)

Match headers use the default 720p Panorama screenshot for each map. The extraction script crops each image around its center and encodes it as an 800 × 260 WebP in `scenery/`.

Round history uses the paths in Valve's `dictRoundResultImage` from `panorama/scripts/common/gamerules_constants.vts_c`. Both teams use the same elimination skull. The scorer identifies the winner with team tint. The surrender flag comes from the vote UI. CS2's scoreboard has no dedicated draw artwork.

| Viewer filename in `outcomes/` | Shipped Panorama source in `panorama/images/icons/` | Meaning |
| --- | --- | --- |
| `kill.svg` | `ui/kill.vsvg_c` | Elimination or player kill |
| `bomb.svg` | `ui/bomb.vsvg_c` | Target bombed |
| `defuse.svg` | `equipment/defuser.vsvg_c` | Bomb defused |
| `time.svg` | `ui/timer.vsvg_c` | Round time expired |
| `rescue.svg` | `ui/rescue.vsvg_c` | Hostages rescued |
| `surrender.svg` | `ui/votesurrender.vsvg_c` | Team surrendered |
| `win.svg` | `ui/trophy.vsvg_c` | Generic win |

To refresh the artwork, supply the installed CS2 package and a matching pair of `images.zip` and `map_data.json` from an Awpy data build. The Python script uses the standard library and calls Source 2 Viewer and `cwebp`. [Source 2 Viewer CLI](https://github.com/ValveResourceFormat/ValveResourceFormat) · [WebP encoder](https://developers.google.com/speed/webp/docs/cwebp)

```sh
python3 scripts/extract_assets.py \
  --cli /path/to/Source2Viewer-CLI \
  --pak "/path/to/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk" \
  --awpy-data /path/to/awpy-data/.work/dist
```

The scenario calculator’s CS2 purchase prices are from Valve’s `scripts/weapons.vdata` at [SteamTracking revision 02649c8](https://github.com/SteamTracking/GameTracking-CS2/blob/02649c8c6f7520efc20baa3c4fb4588cf8668e60/game/csgo/pak01_dir/scripts/weapons.vdata). The calculator sums the carried weapons, grenades, vest, helmet upgrade and CT defuse kit for each living player.
