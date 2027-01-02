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
with the right hash are not fetched again.

Usage::

    python fetch_sources.py [--calibration VERSION] [SOURCES_DIR]

``SOURCES_DIR`` defaults to ``validation/fair/.sources`` for v1.4.1 and to a
versioned directory under it for each later release.
"""

from __future__ import annotations

import argparse
import hashlib
import pathlib
import struct
import sys
import time
import urllib.request
import zlib

from calibration import DEFAULT_CALIBRATION, load_calibration, sha256, sources_dir

USER_AGENT = "wdm-fair-validation/0.1"

# rcmip_inputs.py builds an independent comparison for the default SSP pack.
_rcmip = load_calibration()["rcmip"]
RCMIP_RECORD = _rcmip["record"]
RCMIP_EMISSIONS = _rcmip["name"]
RCMIP_FILES = {RCMIP_EMISSIONS: _rcmip["sha256"]}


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


def fetch(config: dict, dest: pathlib.Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)

    def url(record: str, name: str) -> str:
        return f"https://zenodo.org/api/records/{record}/files/{name}/content"

    def save(source: dict, data: bytes) -> None:
        name = source["name"]
        if hashlib.sha256(data).hexdigest() != source["sha256"]:
            raise RuntimeError(f"SHA-256 mismatch for {name}")
        (dest / name).write_bytes(data)
        print(f"fetched  {name}")

    archived = []
    for source in [*config["sources"].values(), config["rcmip"]]:
        name = source["name"]
        path = dest / name
        if path.is_file() and sha256(path) == source["sha256"]:
            print(f"ok       {name}")
        elif "member" in source:
            archived.append(source)
        else:
            save(source, http_get(url(source.get("record", config["record"]), name)))
    if archived:
        archive = url(config["record"], config["archive"])
        table = {m["name"]: m for m in zip_central_directory(archive)}
        for source in archived:
            save(source, zip_extract(archive, table[source["member"]]))
    print(f"sources are in {dest}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch pinned FaIR calibration inputs")
    parser.add_argument(
        "--calibration", default=DEFAULT_CALIBRATION,
        help=f"fair-calibrate version (default: {DEFAULT_CALIBRATION})",
    )
    parser.add_argument("sources", nargs="?", type=pathlib.Path)
    args = parser.parse_args()
    try:
        config = load_calibration(args.calibration)
    except ValueError as exc:
        parser.error(str(exc))
    fetch(config, args.sources or sources_dir(config))
    return 0


if __name__ == "__main__":
    sys.exit(main())
