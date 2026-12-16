"""Build lossless, content-addressed map files for the replay worker."""

from array import array
import gzip
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
import urllib.request
import zipfile

MAPS = (
    "de_ancient", "de_anubis", "de_cache", "de_cbble", "de_dust2", "de_inferno",
    "de_mirage", "de_nuke", "de_overpass", "de_train", "de_vertigo",
)
VERSION = "2000952"
ARCHIVES = {
    "navs.zip": (".nav", "b70bff7fd43c0c8ed3338827d62c54f3581d4a1b7b8b07e82b46e9d34bf8fd52"),
    "geometry.zip": (".mesh", "1460297816a380a87ac11ef74fa844647ff9e70eb9110bf1cae7675e5706b827"),
}


def planes(data, stride):
    """Group equal byte positions so gzip sees repeated exponents and high bytes."""
    return b"".join(data[i::stride] for i in range(stride))


def pack_mesh(raw):
    # Keep the AWMH header. Preserve every float bit and the original triangle order.
    magic, version, vertices, triangles = struct.unpack_from("<4sIII", raw)
    if (magic, version) != (b"AWMH", 1) or len(raw) != 16 + 12 * (vertices + triangles):
        raise ValueError("Unexpected Awpy mesh format")
    split = 16 + 12 * vertices
    deltas = array("I")
    prev = 0
    for (index,) in struct.iter_unpack("<I", memoryview(raw)[split:]):
        delta = index - prev
        deltas.append((delta << 1) ^ (delta >> 31))
        prev = index
    if sys.byteorder != "little":
        deltas.byteswap()
    return raw[:16] + planes(raw[16:split], 12) + planes(deltas.tobytes(), 4)


root = Path(__file__).resolve().parents[1]
cache = Path(os.environ.get("AWPY_ARCHIVE_CACHE", root / "wasm/target/awpy-data")) / VERSION
output = root / "dist/assets/spatial"
cache.mkdir(parents=True, exist_ok=True)
output.mkdir(parents=True, exist_ok=True)
maps = {}
for archive_name, (suffix, digest) in ARCHIVES.items():
    dest = cache / archive_name
    if not dest.exists() or hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        url = f"https://github.com/pnxenopoulos/awpy-data/releases/download/{VERSION}/{archive_name}"
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected checksum for {archive_name}")
        dest.write_bytes(data)
    with zipfile.ZipFile(dest) as archive:
        for name in MAPS:
            raw = archive.read(name + suffix)
            fingerprint = hashlib.sha256(raw).hexdigest()
            packed = pack_mesh(raw) if suffix == ".mesh" else raw
            # Opaque extension prevents hosts from treating gzip as HTTP content encoding.
            payload = gzip.compress(packed, compresslevel=6, mtime=0)
            (output / f"{name}{suffix}.v1.{fingerprint}.bin").write_bytes(payload)
            maps.setdefault(name, {})[suffix[1:]] = fingerprint

# Include the catalog in the site's versioned module graph. The binary URLs
# depend only on the source content and format, independent of site releases.
(output / "maps.js").write_text("export default " + json.dumps(maps, sort_keys=True) + ";\n")
