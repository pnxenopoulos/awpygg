"""Decode the local packs independently of the exporter and check the GPU buffers."""
import argparse
from array import array
from concurrent.futures import ProcessPoolExecutor
import gzip
import hashlib
import json
from itertools import repeat
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parent
MAPS = (ROOT / "maps.txt").read_text().split()
PACK_VERSION = 1
PACK_FORMAT = f"awpack-v{PACK_VERSION}"
PACK_SUFFIX = f".v{PACK_VERSION}.awpack"
PACK_HEADER = b"AWGG" + struct.pack("<I", PACK_VERSION)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def frame(stream):
    length, = struct.unpack("<I", stream.read(4))
    data = stream.read(length)
    require(len(data) == length, "Truncated gzip frame")
    return gzip.decompress(data)


def decode(data, codec, vertices):
    if codec == "raw":
        return data
    if codec in ("split8", "split16"):
        half = 4 if codec == "split8" else 8
        stride = half * 2
        require(len(data) % stride == 0, "Unaligned texture")
        mid = len(data) // 2
        buf = bytearray(len(data))
        for i in range(half):
            buf[i::stride] = data[i:mid:half]
            buf[half + i::stride] = data[mid + i::half]
        return buf
    width = {"planes32": 32, "planes36": 36, "planes40": 40, "delta32": 4,
             "predict36": 36, "predict40": 40}[codec]
    size, remainder = divmod(len(data), width)
    require(not remainder, "Misaligned data")
    buf = bytearray(len(data))
    for lane in range(width):
        buf[lane::width] = data[lane * size:(lane + 1) * size]
    if codec.startswith("planes"):
        return buf
    numbers = array("I")
    numbers.frombytes(buf)
    if sys.byteorder != "little":
        numbers.byteswap()
    stride = width // 4
    for column in range(1 if codec == "delta32" else 5):
        last = 0
        for i in range(column, len(numbers), stride):
            v = numbers[i]
            last = (last + ((v >> 1) ^ -(v & 1))) & 0xffffffff
            if codec == "delta32" and last >= vertices:
                raise ValueError("Invalid vertex index")
            numbers[i] = last
    if sys.byteorder != "little":
        numbers.byteswap()
    return memoryview(numbers).cast("B")


def check_scene(scene, players):
    sizes = scene["sizes"]
    for kind, count, width in [("vertices", "vertexCount", 36 if players else 40),
                               ("indices", "indexCount", 4), ("poses", "poseFloats", 4)]:
        require(sum(sizes[i] for i in scene.get(kind, [])) == scene.get(count, 0) * width, kind)
    textures = scene["textures"]
    special = set()
    if players:
        require(scene["models"] and scene["equipment"] and scene["clips"] and scene["poseFloats"] > 0,
                "Missing models, equipment or animation")
    else:
        special = {scene["sky"], scene["probeLight"], scene["probeShadow"], *scene["lightmaps"]}
        require(len(scene["probes"]) == len(scene["worldToProbe"]) <= 128, "Invalid probes")
        require([textures[i]["width"] for i in scene["lightmaps"]] == [4096, 4096, 8192],
                "Unexpected lighting layout")
        for draw in scene["draws"]:
            require(0 <= draw["material"] < len(scene["materials"]) and
                    0 <= draw["probe"] < len(scene["probes"]) and
                    0 <= draw["first"] < draw["first"] + draw["count"] <= scene["indexCount"],
                    "Invalid draw range")
    for i, tex in enumerate(textures):
        w, h = tex["width"], tex["height"]
        if i not in special and max(w, h) > 512:
            require(tex["nativeFallback"] and len(tex["levels"]) == 1, "Oversized material")
        require(0 <= tex["offset"] < tex["offset"] + sum(tex["levels"]) <= sizes[tex["block"]],
                "Invalid texture range")
        fmt = tex["format"]
        for length in tex["levels"]:
            if fmt.startswith("bc"):
                require(w % 4 == h % 4 == 0, "Invalid BC mip")
                stride = 8 if fmt[2] in "14" else 16
                size = w * h // 16 * stride
            else:
                require(fmt == "rgba8unorm", "Unexpected texture format")
                size = w * h * 4
            require(length == size * tex["layers"], "Invalid mip length")
            w, h = w // 2, h // 2


def verify(name, directory):
    path = directory / (name + PACK_SUFFIX)
    with path.open("rb") as stream:
        require(stream.read(8) == PACK_HEADER, "Unknown pack format")
        header = json.loads(frame(stream))
        require(header["id"] == name, "Wrong pack ID")
        scene = header["scene"]
        check_scene(scene, name == "players")
        for n, codec, digest in zip(scene["sizes"], header["codecs"], header["hashes"], strict=True):
            data = decode(frame(stream), codec, scene["vertexCount"])
            require(len(data) == n and hashlib.sha256(data).hexdigest() == digest, f"{name} {codec} block mismatch, expected {n} bytes")
        require(not stream.read(1), "Trailing data")
    with path.open("rb") as f:
        checksum = hashlib.sha256()
        while chunk := f.read(1024 * 1024):
            checksum.update(chunk)
        digest = checksum.hexdigest()
    print(f"{name:14} {len(scene['sizes']):3} blocks {path.stat().st_size / 2**20:7.2f} MiB", flush=True)
    return {"file": path.name, "bytes": path.stat().st_size, "sha256": digest,
            "clientVersion": header["clientVersion"], "tag": f"{name}-v{PACK_VERSION}-{header['clientVersion']}"}


def write_manifest(directory, packs):
    require(len({p["clientVersion"] for p in packs.values()}) == 1, "Mixed game versions")
    manifest = {"format": PACK_FORMAT, "packs": packs}
    temp = directory / "manifest.json.tmp"
    temp.write_text(json.dumps(manifest, indent=2) + "\n")
    temp.replace(directory / "manifest.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--map", choices=["all", *MAPS], default="all")
    args = parser.parse_args()
    names = (MAPS if args.map == "all" else [args.map]) + ["players"]
    with ProcessPoolExecutor(max_workers=3) as pool:
        packs = dict(zip(names, pool.map(verify, names, repeat(args.directory)), strict=True))
    write_manifest(args.directory, packs)
    print(f"Verified {len(packs)} packs in {args.directory}")
