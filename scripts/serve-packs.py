"""Preview the awpy.gg build with verified local packs on loopback."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

from awpack.verify import PACK_FORMAT, PACK_SUFFIX


class Preview(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory="dist", **kwargs)

    def send_head(self):
        if self.headers.get("Host") not in {f"localhost:{port}", f"127.0.0.1:{port}"}:
            return self.send_error(403)
        path = urlsplit(self.path).path
        if path in ("/", "/index.html"):
            page = Path("dist/index.html").read_bytes().replace(
                b"<head>", b'<head><meta name="awpy-packs" content="/__packs/manifest.json">', 1)
            stream, size, mime = BytesIO(page), len(page), "text/html"
        elif path in files:
            file = files[path]
            stream, size = file.open("rb"), file.stat().st_size
            mime = "application/json" if file.name == "manifest.json" else "application/octet-stream"
        else:
            return super().send_head()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        return stream


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    port = int(sys.argv[2])
    manifest = directory / "manifest.json"
    files = {"/__packs/manifest.json": manifest}
    catalog = json.loads(manifest.read_text())
    if catalog["format"] != PACK_FORMAT:
        raise ValueError(f"Expected an {PACK_FORMAT} catalog")
    for pack in catalog["packs"].values():
        name = pack["file"]
        if Path(name).name != name or not name.endswith(PACK_SUFFIX):
            raise ValueError("Unexpected pack filename")
        files["/__packs/" + name] = directory / name
    with ThreadingHTTPServer(("127.0.0.1", port), Preview) as server:
        print(f"Previewing packs at http://127.0.0.1:{port}/", flush=True)
        server.serve_forever()
