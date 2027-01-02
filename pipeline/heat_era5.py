"""Fetch the 20 complete years of ERA5 in the owner's manual workflow.

Only the official client configures authentication. Keep job responses, result
locations and all client diagnostics out of the pack and the workflow log.
The downstream build calls verified_inputs() offline, without starting a client.
"""

from __future__ import annotations

import argparse
from contextlib import redirect_stderr, redirect_stdout
from datetime import UTC, date, datetime
import hashlib
import json
import logging
import os
from pathlib import Path
import sys
import tempfile
from urllib.parse import urlsplit
import warnings

import requests

DATASET = "reanalysis-era5-single-levels-monthly-means"
HOST = "cds.climate.copernicus.eu"
API = f"https://{HOST}/api"
YEARS = range(1995, 2015)
MAX_BYTES = 256 * 1024 * 1024  # 2 fields × 12 months × 721 × 1440 doubles plus metadata


def request_for(year: int) -> dict:
    # The CDS form defaults to global coverage on the product's native grid.
    return {
        "product_type": ["monthly_averaged_reanalysis"],
        "variable": ["2m_temperature", "2m_dewpoint_temperature"],
        "year": [str(year)],
        "month": [f"{month:02d}" for month in range(1, 13)],
        "time": ["00:00"],
        "data_format": "netcdf",
        "download_format": "unarchived",
    }


class Direct(requests.Session):
    """Restrict the client to CDS. Use a distinct, anonymous session for each file."""

    def __init__(self, *, download: bool = False):
        super().__init__()
        self.trust_env = False
        self.download = download

    def send(self, request, **kwargs):
        url = urlsplit(request.url)
        host = url.hostname or ""
        allowed = host == HOST
        if self.download:
            allowed = (allowed or host.endswith(".ecmwf.int")) and request.method == "GET"
        if (not allowed or url.scheme != "https" or url.port not in (None, 443)
                or url.username is not None):
            raise ValueError("unexpected ERA5 endpoint")
        kwargs["allow_redirects"] = False
        response = super().send(request, **kwargs)
        if not 200 <= response.status_code < 300:
            response.close()
            raise ValueError("CDS request failed")
        return response


def download_file(result, target: Path) -> None:
    """One anonymous GET. No preflight, resume, redirect or second attempt."""
    size = result.content_length
    if not 0 < size <= MAX_BYTES:
        raise ValueError("unexpected ERA5 result size")
    with Direct(download=True) as transfer:
        with transfer.get(result.location, stream=True, timeout=120) as response:
            with target.open("xb") as output:
                for block in response.iter_content(chunk_size=1024 * 1024):
                    if output.tell() + len(block) > size:
                        raise ValueError("ERA5 result exceeds its declared size")
                    output.write(block)
                if output.tell() != size:
                    raise ValueError("incomplete ERA5 download")


def file_record(path: Path, year: int) -> dict:
    size = path.stat().st_size
    if path.is_symlink() or not path.is_file() or not 0 < size <= MAX_BYTES:
        raise ValueError(f"invalid ERA5 input for {year}")
    with path.open("rb") as stream:
        # CDS NetCDF4 is an HDF5 container. Reject a ZIP or error page promptly.
        if stream.read(8) != b"\x89HDF\r\n\x1a\n":
            raise ValueError(f"expected unarchived NetCDF4 for {year}")
        stream.seek(0)
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"file": path.name, "bytes": size, "sha256": digest, "request": request_for(year)}


def verified_inputs(cache: Path) -> tuple[list[Path], dict]:
    """Reconstruct the index from fixed filenames and the exact cached bytes."""
    index = json.loads((cache / "era5.json").read_bytes())
    paths = [cache / f"{year}.nc" for year in YEARS]
    if index != {
        "dataset": DATASET,
        "retrieved": date.fromisoformat(index["retrieved"]).isoformat(),
        "files": [file_record(path, year) for path, year in zip(paths, YEARS, strict=True)],
    }:
        raise ValueError("ERA5 cache differs from the recorded inputs")
    return paths, index


def acquire(cache: Path, client_factory, download=download_file) -> None:
    cache.mkdir(parents=True, exist_ok=True)
    if cache.is_symlink() or any(cache.iterdir()):
        raise ValueError("use a new or empty directory for the ERA5 cache")
    files = []
    with Direct() as session, tempfile.TemporaryDirectory(dir=cache) as scratch:
        # In this client maximum_tries includes the first attempt. Polling an
        # accepted CDS job never resubmits it. Failed requests stop the build.
        client = client_factory(url=API, session=session, progress=False, maximum_tries=1, timeout=120)
        for year in YEARS:
            result = client.submit_and_wait_on_results(DATASET, request_for(year))
            target = Path(scratch) / f"{year}.nc"
            download(result, target)
            files.append(file_record(target, year))
            target.rename(cache / target.name)
        index = {"dataset": DATASET, "retrieved": datetime.now(UTC).date().isoformat(), "files": files}
        temporary = Path(scratch) / "era5.json"
        temporary.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
        temporary.rename(cache / temporary.name)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args(argv)
    previous = logging.root.manager.disable
    try:
        logging.disable(logging.CRITICAL)
        with open(os.devnull, "w") as sink, redirect_stderr(sink), redirect_stdout(sink), warnings.catch_warnings():
            # Client construction reports a failed initial catalogue call as a warning.
            warnings.filterwarnings("error", category=UserWarning, module=r"ecmwf\.datastores\.client")
            from ecmwf.datastores import Client

            acquire(args.cache, Client)
    except Exception:
        print("ERA5 acquisition stopped. Check CDS access, licence acceptance and the cache directory.", file=sys.stderr)
        return 1
    finally:
        logging.disable(previous)
    return 0


if __name__ == "__main__":
    sys.exit(main())
