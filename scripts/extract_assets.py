"""Refresh the viewer's CS2 artwork and Awpy radar dataset."""

import argparse
import json
from pathlib import Path
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
from zipfile import ZipFile


GAME_ASSETS = Path(__file__).resolve().parents[1] / "site/assets/game"
EQUIPMENT = """
ak47 aug awp bizon famas g3sg1 galilar m249 m4a1 m4a1_silencer mac10 mag7
mp5sd mp7 mp9 negev nova p90 sawedoff scar20 sg556 ssg08 ump45 xm1014
deagle cz75a elite fiveseven glock hkp2000 p250 revolver tec9 usp_silencer
knife knife_t knifegg bayonet knife_bowie knife_butterfly knife_canis knife_cord
knife_css knife_falchion knife_flip knife_gut knife_gypsy_jackknife knife_karambit
knife_kukri knife_m9_bayonet knife_outdoor knife_push knife_skeleton knife_stiletto
knife_survival_bowie knife_tactical knife_twinblade knife_ursus knife_widowmaker
taser c4 hegrenade flashbang smokegrenade molotov incgrenade decoy defuser
kevlar helmet planted_c4 armor armor_helmet assaultsuit assaultsuit_helmet_only
heavy_armor inferno healthshot m4a1_silencer_off usp_silencer_off p2000 world
""".split()

# The scoreboard's dictRoundResultImage in common/gamerules_constants.vts.
# The vote UI supplies the surrender symbol.
OUTCOMES = {
    "kill": "ui/kill",
    "rescue": "ui/rescue",
    "defuse": "equipment/defuser",
    "time": "ui/timer",
    "bomb": "ui/bomb",
    "win": "ui/trophy",
    "surrender": "ui/votesurrender",
}


def export_icons(cli: str, pak: Path, maps: list[str]) -> None:
    icons = {
        f"equipment/{name}.svg": f"panorama/images/icons/equipment/{name}"
        for name in EQUIPMENT
    }
    for side in ("ct", "t"):
        icons[f"teams/{side}.svg"] = f"panorama/images/icons/{side}_logo"
    for name in maps:
        icons[f"badges/{name}.svg"] = f"panorama/images/map_icons/map_icon_{name}"
    for name, source in OUTCOMES.items():
        icons[f"outcomes/{name}.svg"] = f"panorama/images/icons/{source}"

    with TemporaryDirectory() as temp:
        subprocess.run(
            [cli, "-i", str(pak), "-f", ",".join(f"{p}.vsvg_c" for p in sorted(set(icons.values()))),
             "-d", "-o", temp],
            check=True,
        )
        for relative, internal in icons.items():
            source = Path(temp) / f"{internal}.svg"
            if ET.parse(source).getroot().tag != "{http://www.w3.org/2000/svg}svg":
                raise ValueError(f"Invalid SVG from {internal}")
            destination = GAME_ASSETS / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)

    # Awpy uses the event name; Valve's HUD uses the item name.
    equipment = GAME_ASSETS / "equipment"
    shutil.copyfile(equipment / "incgrenade.svg", equipment / "incendiary.svg")


def export_radars(awpy_data: Path) -> list[str]:
    metadata = json.loads((awpy_data / "map_data.json").read_text())
    maps = {}
    radars = GAME_ASSETS / "radars"
    radars.mkdir(parents=True, exist_ok=True)
    with ZipFile(awpy_data / "images.zip") as images:
        for name, transform in metadata.items():
            if f"radars/{name}.png" not in images.namelist():
                continue
            maps[name] = transform
            layers = [name]
            if "lower" in transform.get("verticalsections", {}):
                layers.append(f"{name}_lower")
            for layer in layers:
                data = images.read(f"radars/{layer}.png")
                if data[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack(">II", data[16:24]) != (1024, 1024):
                    raise ValueError(f"Expected a 1024px square radar for {layer}")
                (radars / f"{layer}.png").write_bytes(data)
    (GAME_ASSETS / "maps.json").write_text(json.dumps(maps, indent=2, sort_keys=True) + "\n")
    return list(maps)


def export_scenery(cli: str, pak: Path, maps: list[str]) -> None:
    folder = "panorama/images/map_icons/screenshots/720p"
    paths = [f"{folder}/{name}_png.vtex_c" for name in maps]
    destination = GAME_ASSETS / "scenery"
    destination.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as temp:
        subprocess.run([cli, "-i", str(pak), "-f", ",".join(paths), "-d", "-o", temp], check=True)
        for name in maps:
            screenshot = Path(temp) / folder / f"{name}_png.png"
            with screenshot.open("rb") as image:
                width, height = struct.unpack(">II", image.read(24)[16:24])
            crop_height = min(height, width * 260 // 800)
            subprocess.run(
                ["cwebp", "-quiet", "-crop", "0", str((height - crop_height) // 2),
                 str(width), str(crop_height), "-resize", "800", "0", "-q", "78",
                 str(screenshot), "-o", str(destination / f"{name}.webp")],
                check=True,
            )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", default="Source2Viewer-CLI")
    parser.add_argument("--pak", type=Path, required=True, help="CS2 game/csgo/pak01_dir.vpk")
    parser.add_argument("--awpy-data", type=Path, required=True, help="Directory with map_data.json and images.zip")
    args = parser.parse_args()
    maps = export_radars(args.awpy_data)
    export_icons(args.cli, args.pak, maps)
    export_scenery(args.cli, args.pak, maps)


if __name__ == "__main__":
    main()
