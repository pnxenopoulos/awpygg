"""Download verified packs from a trusted awpy.gg manifest for local preview."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

from awpack.verify import MAPS, PACK_FORMAT, PACK_SUFFIX

DEST = Path(__file__).resolve().parents[1] / "wasm/target/packs"


def request(url):
    return Request(url, headers={"User-Agent": "awpygg/1 (https://awpy.gg)"})


def valid(path, pack):
    if not path.exists() or path.stat().st_size != pack["bytes"]:
        return False
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            sha.update(chunk)
    return sha.hexdigest() == pack["sha256"]


def fetch(names, url):
    with urlopen(request(url), timeout=30) as response:
        base = response.url
        manifest = json.load(response)
    packs = manifest["packs"]
    if (manifest["format"] != PACK_FORMAT or "players" not in packs or
            not set(packs) <= set(MAPS) | {"players"} or
            len({p["clientVersion"] for p in packs.values()}) != 1):
        raise ValueError("Unexpected replay pack catalog")
    wanted = set(packs) if names == ["all"] else set(names) | {"players"}
    if wanted - packs.keys():
        raise ValueError("Unknown packs: " + ", ".join(sorted(wanted - packs.keys())))
    DEST.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=DEST) as tmp:
        selected = {}
        for name, pack in packs.items():
            if pack["file"] != name + PACK_SUFFIX:
                raise ValueError("Unexpected filename for " + name)
            target = DEST / pack["file"]
            if not valid(target, pack):
                if name not in wanted:
                    continue
                print(f"Fetching {name} ({pack['bytes'] / 2**20:.2f} MiB)", flush=True)
                temp = Path(tmp) / target.name
                with urlopen(request(urljoin(base, target.name)), timeout=120) as response, temp.open("wb") as output:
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
    parser.add_argument("--manifest", default=os.getenv("AWPY_PACK_MANIFEST"),
                        help="Trusted manifest URL (defaults to AWPY_PACK_MANIFEST)")
    args = parser.parse_args()
    if not args.manifest or urlsplit(args.manifest).scheme not in ("http", "https"):
        parser.error("Provide an absolute --manifest URL or set AWPY_PACK_MANIFEST")
    fetch(args.maps, args.manifest)
