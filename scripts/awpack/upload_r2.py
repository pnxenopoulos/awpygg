# /// script
# requires-python = ">=3.10"
# dependencies = ["boto3==1.44.13"]
# ///
"""Check the local pack set. Supply --bucket to upload it to Cloudflare R2."""
import argparse
from getpass import getpass
import hashlib
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from verify import MAPS, require


def plan(directory, only=None):
    """Check all selected files before attempting any upload."""
    raw = (directory / "manifest.json").read_bytes()
    catalog = json.loads(raw)
    require(catalog["format"] == "awpack-v2", "Expected a v2 catalog")
    packs = catalog["packs"]
    names = ["players", *([only] if only else MAPS)]
    require(set(names) <= packs.keys(), "Missing map or shared models")
    version = packs["players"]["clientVersion"]
    require(type(version) is int and version > 0, "Invalid CS2 version")
    if only:
        catalog["packs"] = {name: packs[name] for name in names}
        raw = (json.dumps(catalog, indent=2) + "\n").encode()
    else:
        require(set(names) == packs.keys(), "Unexpected catalog entries")
    prefix = f"v2/{version}/"
    objects = []
    for name in names:
        pack = packs[name]
        require(pack["clientVersion"] == version and pack["file"] == f"{name}.v2.awpack",
                f"Unexpected filename or client build for {name}")
        path = directory / pack["file"]
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
        require(path.stat().st_size == pack["bytes"] and digest.hexdigest() == pack["sha256"],
                f"Invalid size or checksum for {path}")
        objects.append((prefix + path.name, path, pack["bytes"], digest.hexdigest()))
    # A one-map preview gets its own index and reuses the same pack URLs as the full set.
    index = f"{only}.manifest.json" if only else "manifest.json"
    objects.append((prefix + index, raw, len(raw), hashlib.sha256(raw).hexdigest()))
    return objects


def token_keys(account, token):
    """Resolve an R2 token to its S3 access key ID and secret in memory."""
    require(token and token.isascii() and token.isprintable() and " " not in token,
            "Set CLOUDFLARE_API_TOKEN to the raw token value.")
    account_path = f"accounts/{account}"
    # Older tokens lack an ownership prefix. Only try the other endpoint
    # when Cloudflare rejects the first verification request.
    if token.startswith("cfat_"):
        paths = [account_path]
    elif token.startswith("cfut_"):
        paths = ["user"]
    else:
        paths = [account_path, "user"]

    for path in paths:
        request = Request(f"https://api.cloudflare.com/client/v4/{path}/tokens/verify")
        request.add_unredirected_header("Authorization", f"Bearer {token}")
        try:
            with urlopen(request, timeout=15) as response:
                data = json.load(response)
        except HTTPError as error:
            error.close()
            if error.code in (400, 401, 403, 404):
                continue
            raise ValueError(f"Cloudflare token verification failed (HTTP {error.code}).") from None
        except (OSError, HTTPException, ValueError):
            raise ValueError("Could not contact Cloudflare or read its token verification response.") from None
        if not isinstance(data, dict) or data.get("success") is not True:
            continue
        result = data.get("result")
        require(isinstance(result, dict) and result.get("status") == "active",
                "Cloudflare did not confirm that the API token is active.")
        key_id = result.get("id")
        require(isinstance(key_id, str) and re.fullmatch(r"[a-fA-F0-9]{32}", key_id),
                "Cloudflare returned an invalid token ID.")
        # https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token
        return key_id, hashlib.sha256(token.encode()).hexdigest()
    raise ValueError("Cloudflare rejected the token. Check CLOUDFLARE_API_TOKEN and R2_ACCOUNT_ID.")


def credentials():
    account = (os.getenv("R2_ACCOUNT_ID") or input("Cloudflare account ID: ")).strip()
    require(re.fullmatch(r"[a-fA-F0-9]{32}", account), "Expected the 32-character Cloudflare account ID")
    token = os.getenv("CLOUDFLARE_API_TOKEN")
    if token:
        access, secret = token_keys(account, token.strip())
        return account, access, secret
    access = os.getenv("R2_ACCESS_KEY_ID") or getpass("R2 Access Key ID: ").strip()
    secret = os.getenv("R2_SECRET_ACCESS_KEY") or getpass("R2 Secret Access Key: ").strip()
    require(access and secret, "R2 access keys are required")
    return account, access, secret


def client():
    import boto3
    from botocore.config import Config

    account, access, secret = credentials()
    return boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                        region_name="auto", aws_access_key_id=access, aws_secret_access_key=secret,
                        config=Config(request_checksum_calculation="when_required",
                                      retries={"mode": "standard", "max_attempts": 5}))


def upload(s3, bucket, objects):
    from boto3.s3.transfer import TransferConfig
    from botocore.exceptions import ClientError

    transfer = TransferConfig(multipart_chunksize=16 * 1024**2, max_concurrency=4)
    for key, source, size, digest in objects:
        def matches():
            try:
                head = s3.head_object(Bucket=bucket, Key=key)
            except ClientError as error:
                if error.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
                    return False
                raise
            require(head["ContentLength"] == size and head["Metadata"].get("sha256") == digest,
                    f"Existing object differs at {key}. Stopping to protect this build.")
            return True

        if matches():
            print(f"Already uploaded {key}")
            continue
        print(f"Uploading {key} ({size / 2**20:.2f} MiB)", flush=True)
        metadata = {"sha256": digest}
        if isinstance(source, Path):
            s3.upload_file(str(source), bucket, key, Config=transfer, ExtraArgs={
                "ContentType": "application/octet-stream", "Metadata": metadata,
                "CacheControl": "public, max-age=31536000, immutable"})
        else:
            s3.put_object(Bucket=bucket, Key=key, Body=source, Metadata=metadata,
                          ContentType="application/json", CacheControl="no-cache")
        require(matches(), f"Could not confirm upload of {key}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory containing the verified pack manifest")
    parser.add_argument("--map", choices=MAPS, help="Upload one map and shared models with a separate preview manifest")
    parser.add_argument("--bucket", help="Upload to this existing R2 bucket. Omit for a local check.")
    args = parser.parse_args()
    objects = plan(args.directory, args.map)
    print(f"Verified {len(objects) - 1} packs ({sum(o[2] for o in objects) / 2**20:.2f} MiB)")
    if args.bucket:
        try:
            s3 = client()
        except ValueError as error:
            parser.error(str(error))
        upload(s3, args.bucket, objects)
    else:
        print("Local check only. No upload requested.")
    print("Manifest path /" + objects[-1][0])
