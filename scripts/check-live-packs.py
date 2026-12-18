# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright==1.65.0"]
# ///
"""Exercise a local Pages build and live R2 packs in a fresh Chromium profile."""
from argparse import ArgumentParser
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "https://awpy.gg/"
ASSETS = "https://assets.awpy.gg/"


def local_site(route):
    # Serve the build under the allowed origin. The browser still enforces CORS
    # for the real cross-origin requests, and no change to DNS or R2 is needed.
    path = (DIST / (urlsplit(route.request.url).path.lstrip("/") or "index.html")).resolve()
    if path.is_relative_to(DIST) and path.is_file():
        route.fulfill(path=path)
    else:
        route.fulfill(status=404)


def check(page, demo):
    page.set_default_timeout(180_000)
    page.context.route(ORIGIN + "**", local_site)
    requests, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request.url) if request.url.startswith(ASSETS) else None)
    page.goto(ORIGIN)
    manifest = page.locator('meta[name="awpy-packs"]')
    assert manifest.count() and manifest.get_attribute("content").startswith(ASSETS), "Build with the R2 manifest first"

    def open_replay():
        page.locator("#file").set_input_files(demo)
        page.locator("#view-3d").wait_for(state="visible")
        assert not requests, "Radar should not request 3D files"
        page.locator("#view-3d").click()
        page.locator(".scene-packs > :visible").first.wait_for()

    def loaded():
        page.locator(".pack-loading").wait_for(state="hidden")
        assert page.locator(".pack-offer").is_hidden() and page.locator(".pack-retry").is_hidden(), errors
        assert not errors, errors

    open_replay()
    page.locator(".pack-offer").wait_for(state="visible")
    assert requests == [manifest.get_attribute("content")]
    page.locator(".pack-offer button:first-child").click()
    page.locator(".pack-retry").click()
    accept = page.locator(".pack-offer .gold")
    print(accept.inner_text(), flush=True)
    assert all(url.endswith("manifest.json") for url in requests)
    accept.click()
    loaded()
    packs = [url.rsplit("/", 1)[-1] for url in requests if url.endswith(".awpack")]
    assert len(packs) == 2 and "players.v1.awpack" in packs, requests
    cached = page.evaluate("""async () => (await (await caches.open('awpy-packs-v1')).keys())
        .map(request => request.url.split('/').at(-2))""")
    assert sorted(cached) == sorted(packs), cached
    print("Loaded and cached", *packs, flush=True)

    requests.clear()
    page.reload()
    open_replay()
    loaded()
    assert requests == [manifest.get_attribute("content")], requests
    print("Reloaded from cache. Only the manifest was requested from R2.")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("demo", type=Path, help="Local .dem for a supported map")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=[
            "--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=vulkan",
            "--use-vulkan=swiftshader", "--enable-features=Vulkan", "--disable-vulkan-surface",
            "--disable-gpu-watchdog",
        ])
        check(browser.new_page(), args.demo)
        browser.close()
