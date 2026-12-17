"""Fetch verified awpygg-data releases for a local preview or a static asset host."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from urllib.request import urlopen

REPO = "pnxenopoulos/awpygg-data"
REVISION = "24446c013cd45389977d86c83697c95bfc557b5b75d32bef6d13d675b94d687f"
CATALOG_SHA256 = "546139c0af290def2e4533f98bbd39cea18a577b1fe780a07fee3347d2c83234"
DEST = Path(__file__).resolve().parents[1] / "wasm/target/packs"


def valid(path, pack):
    if not path.exists() or path.stat().st_size != pack["bytes"]:
        return False
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            sha.update(chunk)
    return sha.hexdigest() == pack["sha256"]


def fetch(names):
    with urlopen(f"https://raw.githubusercontent.com/{REPO}/{REVISION}/manifest.json", timeout=30) as r:
        catalog = r.read()
    if hashlib.sha256(catalog).hexdigest() != CATALOG_SHA256:
        raise ValueError("Unexpected replay pack catalog")
    manifest = json.loads(catalog)
    packs = manifest["packs"]
    wanted = set(packs) if names == ["all"] else set(names) | {"players"}
    if wanted - packs.keys():
        raise ValueError("Unknown packs: " + ", ".join(sorted(wanted - packs.keys())))
    DEST.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=DEST) as tmp:
        selected = {}
        for name, pack in packs.items():
            target = DEST / pack["file"]
            if not valid(target, pack):
                if name not in wanted:
                    continue
                print(f"Fetching {name} ({pack['bytes'] / 2**20:.2f} MiB)", flush=True)
                url = f"https://github.com/{REPO}/releases/download/{pack['tag']}/{target.name}"
                temp = Path(tmp) / target.name
                with urlopen(url, timeout=120) as response, temp.open("wb") as output:
                    shutil.copyfileobj(response, output)
                if not valid(temp, pack):
                    raise ValueError("Unexpected pack checksum for " + name)
                temp.replace(target)
            selected[name] = pack
        manifest["packs"] = selected
        index = Path(tmp) / "manifest.json"
        index.write_text(json.dumps(manifest, indent=2) + "\n")
        index.replace(DEST / index.name)
    print(f"Verified {len(selected)} packs in {DEST}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("maps", nargs="+", help="Map IDs, for example de_dust2, or all")
    fetch(parser.parse_args().maps)
