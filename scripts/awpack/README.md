# Build an `.awpack` for awpy.gg

Run these commands from the **awpygg repository root**. A map pack holds the static world, textures and lighting. The separate `players.v1.awpack` contains both teams, weapons, first-person arms and animation samples. The browser uses `manifest.json` to find and verify both files.

## Build Dust II

Install the **.NET 10 SDK**, **Python 3.10+** and **Make**. Use a local Steam installation of CS2. The exporter reads the game files and writes new files under `scripts/awpack/out/`. The first build restores [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat) from NuGet. Allow several GiB of free disk space for all maps.

On Ubuntu or WSL, run

```sh
make packs MAP=de_dust2
```

The default Steam path is `/mnt/c/Program Files (x86)/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo`. For a different Steam library, set the path before running Make.

```sh
export CS2_DIR="/path/to/Counter-Strike Global Offensive/game/csgo"
make packs MAP=de_dust2
```

Check that `$CS2_DIR` contains `steam.inf`, `pak01_dir.vpk` and `maps/de_dust2.vpk`. The reader also opens `$CS2_DIR/../core/pak01_dir.vpk`. Let Steam finish updating before you start.

A successful build prints `Verified 2 packs` and leaves these files together.

```text
scripts/awpack/out/de_dust2/
  de_dust2.v1.awpack
  players.v1.awpack
  manifest.json
```

Use any [supported map ID](maps.txt) in place of `de_dust2`. To build all eleven maps and one shared pack, run

```sh
make packs MAP=all
```

The full set goes into `scripts/awpack/out/all/`. Set `PACK_DIR` to override the output location. Use a separate directory per set because rebuilding replaces the manifest for that directory. Generated assets stay out of Git and the Pages artifact.

## Preview existing packs

With the [site build tools](../../README.md#run-locally) installed, use the same `MAP` value as the build.

```sh
make serve-packs MAP=de_dust2
```

Open [the local preview](http://127.0.0.1:4185/), load a matching demo and select **3D**. The detailed renderer requires WebGPU and BC texture compression. Choose **Download** to load missing packs from the local server. Check that the map and player requests succeed in the browser's Network tab. On a cached replay the browser can reuse both packs. Stop the server with Ctrl+C.

If you already have a directory containing the manifest and packs, use `make serve-packs PACK_DIR="/path/to/packs"`. To preview files from a trusted HTTPS host without a CS2 installation, set `AWPY_PACK_MANIFEST` to the full manifest URL and run

```sh
python3 scripts/fetch-packs.py de_dust2
make serve-packs PACK_DIR=wasm/target/packs
```

## Test live R2 downloads

The bucket allows the `https://awpy.gg` origin. To test the local Pages build against live R2, run this optional check with a local demo from a supported map. It downloads one map and the shared pack into a temporary browser profile each run. For Dust II that totals about 241 MiB.

```sh
AWPY_PACK_MANIFEST=https://assets.awpy.gg/v1/2000955/manifest.json make build
uv run --with playwright==1.65.0 playwright install chromium
uv run scripts/check-live-packs.py /path/to/match.dem
```

The test serves `dist/` as `https://awpy.gg` inside isolated Chromium. Requests to `assets.awpy.gg` use real browser CORS checks. It verifies that Radar makes no R2 requests and that both files download only after consent. After a page reload, only the manifest should be requested. The demo stays local. This test runs separately from the offline pack checks in `make build`.

## Export an individual file

For a single binary, invoke the [.NET exporter](Program.cs) directly. This also works without Make. Use `players` in place of the map ID to build the shared file. The browser needs the verified manifest alongside both files.

```sh
out=scripts/awpack/out/de_dust2
dotnet build scripts/awpack -c Release
dotnet scripts/awpack/bin/Release/net10.0/Pack.dll "$CS2_DIR" de_dust2 "$out"
dotnet scripts/awpack/bin/Release/net10.0/Pack.dll "$CS2_DIR" players "$out"
python3 scripts/awpack/verify.py "$out" --map de_dust2
```

[verify.py](verify.py) independently decodes the blocks, validates texture sizes, draw ranges and indices, checks the original GPU buffer hashes, and writes the file sizes and SHA-256 digests into the manifest. The verifier rejects mixed CS2 client versions. If Steam changed builds mid-export, rebuild the set together. For a full set, omit `--map` from the verification command.

## Upload to R2

This step is optional. Use [uv](https://docs.astral.sh/uv/) to run [upload_r2.py](upload_r2.py). Omit `--bucket` for a local check. The examples use the R2 bucket `awpygg` in the default jurisdiction. Use the exact bucket name covered by the token, even when the public hostname is `assets.awpy.gg`.

Create an [R2 API token](https://developers.cloudflare.com/r2/api/tokens/) with **Object Read & Write** access scoped to the bucket. Set these two variables in Bash or WSL. Paste the raw token value at the hidden prompt.

```bash
read -rsp "Cloudflare account ID: " R2_ACCOUNT_ID
echo
export R2_ACCOUNT_ID
read -rsp "Cloudflare API token: " CLOUDFLARE_API_TOKEN
echo
export CLOUDFLARE_API_TOKEN
```

The uploader verifies the account or user token with Cloudflare and [derives the S3 credentials](https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token) in memory. A local check skips authentication.

```sh
# Local check of the Dust II build
uv run scripts/awpack/upload_r2.py scripts/awpack/out/de_dust2 --map de_dust2

# Check list and read access without writing to the bucket
uv run scripts/awpack/upload_r2.py scripts/awpack/out/all --bucket awpygg --check-access

# Upload Dust II and the shared pack
uv run scripts/awpack/upload_r2.py scripts/awpack/out/de_dust2 --map de_dust2 --bucket awpygg

# Upload the complete set after building MAP=all
uv run scripts/awpack/upload_r2.py scripts/awpack/out/all --bucket awpygg
```

Run `unset CLOUDFLARE_API_TOKEN R2_ACCOUNT_ID` when finished. A supplied token takes precedence over the S3 keys. With the token unset, the uploader still accepts `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` or prompts for them. Keep credentials out of Git and the website.

Files go under `v1/<ClientVersion>/`. The first component identifies the AWPACK format. The second identifies the installed CS2 build from `steam.inf`. For example, a full upload of build 2000955 produces `v1/2000955/manifest.json` with format `awpack-v1`. A Dust II preview writes `de_dust2.manifest.json` in the same directory. The uploader skips matching objects, stops on conflicts and writes the manifest last.

For public hosting, configure a [custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/) and the [dashboard CORS rule](r2-cors.json). The [Pages workflow](../../.github/workflows/deploy.yml) defaults to `https://assets.awpy.gg/v1/2000955/manifest.json`. To override that default, set the awpygg Actions variable `AWPY_PACK_MANIFEST` to the public HTTPS URL of the chosen manifest and rebuild the site. The URL is visible in the page. The build rejects credentials, query strings and fragments. Only distribute content you have permission to share.

## How the format works

- [MapScene.cs](../local-cs2/MapScene.cs) reads a single static world node with CS2 lighting format 8.2. Materials use native mip levels up to 512 px, or the smallest available level when no smaller mip exists. The tested maps use 4096 px irradiance and directional lighting, 8192 px shadows, an HDR sky and native light probes.
- [ReplayModels.cs](../local-cs2/ReplayModels.cs) and [ReplayEquipment.cs](../local-cs2/ReplayEquipment.cs) sample the rigs and animation clips. [VertexPool.cs](../local-cs2/VertexPool.cs) removes unused vertices and shares vertices only when their packed attributes match, preserving seams and skin weights.
- The file begins with `AWGG` and a little-endian 32-bit format version of 1. Each frame has a little-endian 32-bit compressed byte count followed by one gzip member. The first expands to JSON with `id`, `clientVersion`, `scene`, `codecs` and `hashes`. The remaining frames correspond to the GPU blocks in `scene.sizes`.
- The exporter chooses lossless byte layouts per block. Keep [the browser decoder](../../site/map3d/packs.js) and [Python verifier](verify.py) in sync when changing codecs. Run `python3 -m unittest discover -s scripts/awpack` and `make build` to check the formats without a CS2 installation.
