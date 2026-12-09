"""Package Awpy's navigation and visibility data for per-map browser downloads."""

import gzip
import hashlib
import json
from pathlib import Path
import shutil
import urllib.request
import zipfile

VERSION = "2000952"
ARCHIVES = {
    "navs.zip": (".nav", "b70bff7fd43c0c8ed3338827d62c54f3581d4a1b7b8b07e82b46e9d34bf8fd52"),
    "geometry.zip": (".mesh", "1460297816a380a87ac11ef74fa844647ff9e70eb9110bf1cae7675e5706b827"),
}
root = Path(__file__).resolve().parents[1]
cache = root / "wasm/target/awpy-data" / VERSION
output = root / "dist/assets/spatial"
cache.mkdir(parents=True, exist_ok=True)
output.mkdir(parents=True, exist_ok=True)
maps = {}
for name, (suffix, digest) in ARCHIVES.items():
    dest = cache / name
    if not dest.exists() or hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        url = f"https://github.com/pnxenopoulos/awpy-data/releases/download/{VERSION}/{name}"
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected checksum for {name}")
        dest.write_bytes(data)
    with zipfile.ZipFile(dest) as archive:
        for entry in archive.namelist():
            path = Path(entry)
            if path.name != entry or path.suffix != suffix:
                continue
            with archive.open(entry) as source, (output / (entry + ".gz")).open("wb") as raw:
                with gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=6, mtime=0) as target:
                    shutil.copyfileobj(source, target)
            maps.setdefault(path.stem, []).append(suffix)
(output / "maps.json").write_text(json.dumps(maps, sort_keys=True))
