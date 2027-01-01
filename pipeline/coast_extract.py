"""Which streets a coast bundle is cut from, and the name of that extract. Standard library only."""

from __future__ import annotations

import hashlib
import json

RELEASE = "2026-12-16.0"
STREETS = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "unknown"]


def extract_id(place: dict) -> str:
    """Name of a place's extract, in the cache and among the pinned hashes of pipeline/coast_inputs.json.

    It ends in a hash of everything that selects rows, so that another box, street class or
    hospital is another extract, never the files of an earlier one.
    """
    selection = {"box": [float(x) for x in place["box"]], "streets": sorted(STREETS), "places": sorted(h["key"] for h in place["hospitals"])}
    digest = hashlib.sha256(json.dumps(selection, sort_keys=True).encode()).hexdigest()
    return f"overture/{RELEASE}/{place['id']}-{digest[:12]}"
