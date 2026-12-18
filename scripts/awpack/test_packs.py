import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest

from upload_r2 import plan
from verify import MAPS, decode, write_manifest


class Packing(unittest.TestCase):
    def test_vertices(self):
        for stride in (36, 40):
            rows = [[0, 1, 2, 0x80000000, 0xffffffff], [0xffffffff, 0, 4, 0, 1]]
            encoded = [[0, 2, 4, 0xffffffff, 1], [1, 1, 4, 0xffffffff, 4]]

            def records(words):
                return b"".join(struct.pack("<5I", *row) + bytes(range(stride - 20)) for row in words)

            raw = records(encoded)
            planes = b"".join(raw[i::stride] for i in range(stride))
            self.assertEqual(bytes(decode(planes, f"predict{stride}", 2)), records(rows))

    def test_textures(self):
        for width in (8, 16):
            raw = bytes(range(4 * width))
            halves = [raw[i:i + width // 2] for i in range(0, len(raw), width // 2)]
            encoded = b"".join(halves[::2] + halves[1::2])
            self.assertEqual(decode(encoded, f"split{width}", 0), raw)

    def test_preview_and_full_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            packs = {}
            for name in [*MAPS, "players"]:
                path = directory / f"{name}.v1.awpack"
                data = b"AWGG\x01\0\0\0" + name.encode()
                path.write_bytes(data)
                packs[name] = dict(file=path.name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest(),
                                   clientVersion=42)
            write_manifest(directory, packs)
            full = plan(directory)
            self.assertEqual(len(full), len(MAPS) + 2)
            self.assertEqual(full[-1][0], "v1/42/manifest.json")
            self.assertEqual(json.loads(full[-1][1])["format"], "awpack-v1")
            preview = plan(directory, "de_dust2")
            self.assertEqual([key for key, *_ in preview],
                             ["v1/42/players.v1.awpack", "v1/42/de_dust2.v1.awpack",
                              "v1/42/de_dust2.manifest.json"])
            self.assertEqual(set(json.loads(preview[-1][1])["packs"]), {"players", "de_dust2"})
            packs["players"]["clientVersion"] += 1
            with self.assertRaisesRegex(ValueError, "Mixed game versions"):
                write_manifest(directory, packs)
            # Failed validation must leave the last verified manifest intact.
            self.assertEqual(plan(directory), full)
            players = directory / "players.v1.awpack"
            players.write_bytes(b"AWGG\x02\0\0\0players")
            with self.assertRaisesRegex(ValueError, "header"):
                plan(directory)
            players.write_bytes(b"AWGG\x01\0\0\0changed")
            with self.assertRaisesRegex(ValueError, "checksum"):
                plan(directory)
