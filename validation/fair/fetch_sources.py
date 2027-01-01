#!/usr/bin/env python
"""Download the upstream inputs of the scenario pack and of the RCMIP comparison.

The pack comes from one Zenodo record, the fair-calibrate v1.4.1 release
(https://doi.org/10.5281/zenodo.10566813). The record states CC BY 4.0, but
some of the datasets it was compiled from state CC BY-SA 4.0; see
``upstreams.py``. The files are:

* four small CSV files published next to the archive, fetched whole;
* four files that only exist inside the 3.8 GB ``fair_calibrate.zip`` (three
  inputs and the upstream projection script, kept for reference). These
  are pulled out with HTTP range requests (read the zip central directory,
  then only the bytes of the wanted members), so the archive itself is never
  downloaded.

``rcmip_inputs.py`` reads one file (48 MB) of a second record, the RCMIP protocol
v5.1.0 (https://doi.org/10.5281/zenodo.4589756, CC BY-SA 4.0), fetched whole.

Each file is checked against a pinned SHA-256. Files that are already present
with the right hash are not fetched again, so the script is cheap to rerun and
makes at most thirteen requests.

Usage::

    python fetch_sources.py [SOURCES_DIR]

``SOURCES_DIR`` defaults to ``validation/fair/.sources`` (git-ignored).
"""

from __future__ import annotations

import hashlib
import pathlib
import struct
import sys
import time
import urllib.request
import zlib

RECORD = "10566813"
BASE = f"https://zenodo.org/api/records/{RECORD}/files"
ZIP_URL = f"{BASE}/fair_calibrate.zip/content"
USER_AGENT = "wdm-fair-validation/0.1"

#: Files published directly on the record: name -> sha256.
RECORD_FILES = {
    "calibrated_constrained_parameters.csv": (
        "76e2b9156ed26aa2730aa7023f1e40025a3637fe479df18e822120eff001848c"
    ),
    "CH4_lifetime.csv": (
        "32e517971f03cd325b3042b5c933f4d3fde9f0d56699b0da5bf928331d1a4848"
    ),
    "landuse_scale_factor.csv": (
        "b730032c575e7ad4a6c274c38216fa58c289bab284a6eab62bd7f646284a3c3c"
    ),
    "lapsi_scale_factor.csv": (
        "7dbc6a521375c93265d1c2c2cbf01decc38d27fcf5c9186b40931453086c720d"
    ),
}

#: Members of fair_calibrate.zip: path in the archive -> (local name, sha256).
ZIP_MEMBERS = {
    "output/fair-2.1.3/v1.4/all-2022/emissions/ssps_harmonized_1750-2499.nc": (
        "ssps_harmonized_1750-2499.nc",
        "f86832d0a9ae0331312b4d3d1cee85e0278fb3146b72a3275c58cb149bb617c3",
    ),
    "data/forcing/solar_erf_timebounds.csv": (
        "solar_erf_timebounds.csv",
        "129e6d00d505eea4559e54f16f4b3fc19ceaad715ac4308108829ac5ad1cb5b4",
    ),
    "data/forcing/volcanic_ERF_1750-2101_timebounds.csv": (
        "volcanic_ERF_1750-2101_timebounds.csv",
        "a051cea4531b1fd4a662e3dd17ef022f97a54cac8ba5d8e48599ec19b8b82f91",
    ),
    # Not an input: the upstream recipe that build_pack.py and make_golden.py
    # follow, kept beside the data for reference.
    "input/fair-2.1.3/v1.4/all-2022/constraining/05_constrained-ssp-projections.py": (
        "05_constrained-ssp-projections.py",
        "441d9e705e9e7369500d7b3a7ab026e3de66b52e180fccb01b3e87b07cbcfeb2",
    ),
}

RCMIP_RECORD = "4589756"
RCMIP_EMISSIONS = "rcmip-emissions-annual-means-v5-1-0.csv"
#: Files of the RCMIP protocol record: name -> sha256.
RCMIP_FILES = {
    RCMIP_EMISSIONS: "2af9f90c42f9baa813199a902cdd83513fff157a0f96e1d1e6c48b58ffb8b0c1",
}


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def http_get(url: str, byte_range: tuple[int, int] | None = None) -> bytes:
    """GET ``url`` (optionally an inclusive byte range), politely."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    if byte_range is not None:
        request.add_header("Range", f"bytes={byte_range[0]}-{byte_range[1]}")
    time.sleep(1.0)  # be gentle: Zenodo rate-limits aggressive clients
    with urllib.request.urlopen(request, timeout=300) as response:
        data = response.read()
    if byte_range is not None and len(data) != byte_range[1] - byte_range[0] + 1:
        raise RuntimeError(f"range request to {url} returned {len(data)} bytes")
    return data


def zip_size(url: str) -> int:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Range": "bytes=0-0"}
    )
    with urllib.request.urlopen(request, timeout=300) as response:
        return int(response.headers["Content-Range"].split("/")[1])


def zip_central_directory(url: str) -> list[dict]:
    """Read the member table of a remote zip without downloading the zip."""
    size = zip_size(url)
    tail_start = max(0, size - 65536)
    tail = http_get(url, (tail_start, size - 1))
    eocd = tail.rfind(b"PK\x05\x06")
    if eocd < 0:
        raise RuntimeError("zip end-of-central-directory record not found")
    cd_size, cd_offset = struct.unpack("<II", tail[eocd + 12 : eocd + 20])
    if cd_offset == 0xFFFFFFFF or cd_size == 0xFFFFFFFF:  # zip64
        eocd64 = tail.rfind(b"PK\x06\x06")
        cd_size, cd_offset = struct.unpack("<QQ", tail[eocd64 + 40 : eocd64 + 56])
    cd = http_get(url, (cd_offset, cd_offset + cd_size - 1))

    members = []
    pos = 0
    while pos < len(cd) and cd[pos : pos + 4] == b"PK\x01\x02":
        (method, _time, _date, crc, csize, usize, name_len, extra_len, comment_len) = (
            struct.unpack("<HHHIIIHHH", cd[pos + 10 : pos + 34])
        )
        (offset,) = struct.unpack("<I", cd[pos + 42 : pos + 46])
        name = cd[pos + 46 : pos + 46 + name_len].decode()
        extra = cd[pos + 46 + name_len : pos + 46 + name_len + extra_len]
        cursor = 0
        while cursor + 4 <= len(extra):  # zip64 extended information
            header_id, header_size = struct.unpack("<HH", extra[cursor : cursor + 4])
            if header_id == 1:
                values = extra[cursor + 4 : cursor + 4 + header_size]
                index = 0
                if usize == 0xFFFFFFFF:
                    (usize,) = struct.unpack("<Q", values[index : index + 8])
                    index += 8
                if csize == 0xFFFFFFFF:
                    (csize,) = struct.unpack("<Q", values[index : index + 8])
                    index += 8
                if offset == 0xFFFFFFFF:
                    (offset,) = struct.unpack("<Q", values[index : index + 8])
            cursor += 4 + header_size
        members.append(
            dict(name=name, method=method, crc=crc, csize=csize, offset=offset)
        )
        pos += 46 + name_len + extra_len + comment_len
    return members


def zip_extract(url: str, member: dict) -> bytes:
    """Fetch and inflate one member of a remote zip."""
    header = http_get(url, (member["offset"], member["offset"] + 29))
    name_len, extra_len = struct.unpack("<HH", header[26:30])
    start = member["offset"] + 30 + name_len + extra_len
    data = http_get(url, (start, start + member["csize"] - 1))
    if member["method"] == 8:
        data = zlib.decompress(data, -15)
    elif member["method"] != 0:
        raise RuntimeError(f"unsupported zip compression method {member['method']}")
    if zlib.crc32(data) != member["crc"]:
        raise RuntimeError(f"CRC mismatch for {member['name']}")
    return data


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    dest = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here / ".sources"
    dest.mkdir(parents=True, exist_ok=True)

    def have(name: str, digest: str) -> bool:
        path = dest / name
        return path.exists() and sha256(path) == digest

    whole = [(BASE, name, digest) for name, digest in RECORD_FILES.items()]
    rcmip = f"https://zenodo.org/api/records/{RCMIP_RECORD}/files"
    whole += [(rcmip, name, digest) for name, digest in RCMIP_FILES.items()]
    for base, name, digest in whole:
        if have(name, digest):
            print(f"ok       {name}")
            continue
        (dest / name).write_bytes(http_get(f"{base}/{name}/content"))
        if sha256(dest / name) != digest:
            raise RuntimeError(f"SHA-256 mismatch for {name}")
        print(f"fetched  {name}")

    missing = {
        member: (name, digest)
        for member, (name, digest) in ZIP_MEMBERS.items()
        if not have(name, digest)
    }
    for member, (name, _digest) in ZIP_MEMBERS.items():
        if member not in missing:
            print(f"ok       {name}")
    if missing:
        table = {m["name"]: m for m in zip_central_directory(ZIP_URL)}
        for member, (name, digest) in missing.items():
            (dest / name).write_bytes(zip_extract(ZIP_URL, table[member]))
            if sha256(dest / name) != digest:
                raise RuntimeError(f"SHA-256 mismatch for {name}")
            print(f"fetched  {name}  (from fair_calibrate.zip)")
    print(f"sources are in {dest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
