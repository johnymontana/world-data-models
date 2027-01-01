#!/usr/bin/env python3
"""Build packs/ar6-warming: IPCC AR6 assessed global warming for five SSPs.

    python3 pipeline/build_ar6_warming_pack.py [packs/ar6-warming]

Downloads six CSV files from the CEDA archive (CC BY 4.0), checks each against
a pinned SHA-256 and writes them unmodified beside a manifest. Standard library
only. See packs/ar6-warming/README.md for what the files hold and why these are
used and not the printed Table SPM.1.
"""

import hashlib
import json
import sys
import urllib.request
from pathlib import Path

ARCHIVE = "https://dap.ceda.ac.uk/badc/ar6_wg1/data/spm"
LICENCE = {"spdx": "CC-BY-4.0", "url": "https://creativecommons.org/licenses/by/4.0/"}
REPORT = (
    "IPCC, 2021: Summary for Policymakers. In: Climate Change 2021: The Physical Science Basis. "
    "Contribution of Working Group I to the Sixth Assessment Report of the Intergovernmental Panel on "
    "Climate Change. Cambridge University Press, pp. 3-32, doi:10.1017/9781009157896.001"
)
FIGURES = {
    "spm_04": {
        "doi": "10.5285/bd65331b1d344ccca44852e495d3a049",
        "attribution": "Rogelj, J.; Smith, C.; Plattner, G.-K.; Meinshausen, M.; Szopa, S.; Milinski, S.; Marotzke, J. (2021): "
        "Summary for Policymakers of the Working Group I Contribution to the IPCC Sixth Assessment Report - "
        "data for Figure SPM.4 (v20210809). NERC EDS Centre for Environmental Data Analysis.",
    },
    "spm_08": {
        "doi": "10.5285/98af2184e13e4b91893ab72f301790db",
        "attribution": "Fyfe, J.; Fox-Kemper, B.; Kopp, R.; Garner, G. (2021): "
        "Summary for Policymakers of the Working Group I Contribution to the IPCC Sixth Assessment Report - "
        "data for Figure SPM.8 (v20210809). NERC EDS Centre for Environmental Data Analysis.",
    },
}
SSPS = {"ssp119": "1_1_9", "ssp126": "1_2_6", "ssp245": "2_4_5", "ssp370": "3_7_0", "ssp585": "5_8_5"}

FILES = [
    {
        "path": "ts_warming_ranges_1850-1900_base_panel_b.csv",
        "figure": "spm_04",
        "panel": "panel_b",
        "title": "Assessed warming in 2081-2100 by scenario and cause, AR6 Figure SPM.4b",
        "description": "Rows with forcing 'total' are the assessed best estimate (p50) and very likely range (p05, p95), "
        "deg C above 1850-1900. They equal the long-term column of Table SPM.1.",
    },
    *(
        {
            "path": f"tas_global_SSP{code}.csv",
            "figure": "spm_08",
            "panel": "panel_a",
            "scenario": scenario,
            "title": f"Global surface air temperature 2015-2099, {scenario}, AR6 Figure SPM.8a",
            "description": "Annual assessed mean and very likely range (5%, 95%), deg C above 1850-1900.",
        }
        for scenario, code in SSPS.items()
    ),
]
# What the archive served on 2027-01-01.
PINNED = {
    "ts_warming_ranges_1850-1900_base_panel_b.csv": "e33133030f5d41f5e0906f20f399a43dd1e6c74705cd031795cee0757d37dd29",
    "tas_global_SSP1_1_9.csv": "276d73dc20fc0320e7574f370dd5f092460f514508c4bf3540da304ef0d2cb06",
    "tas_global_SSP1_2_6.csv": "1bf46a21fe4e171f7b4e1022ee55fb321691e0a4a05f161277b19b55c01872ae",
    "tas_global_SSP2_4_5.csv": "8efd09db55091c629d019d9bfb722986f7ff42ec7957df8a02cc0f6ec5be7d9c",
    "tas_global_SSP3_7_0.csv": "737ce1263b713a8273ea39c59c3c56405658993e0bae965e4f55d95f3abbd988",
    "tas_global_SSP5_8_5.csv": "8e97e9b7bc77a5b5bd4c05e426ff79ada56cecebc4349eabea73b8d0753553c7",
}


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "packs/ar6-warming")
    out.mkdir(parents=True, exist_ok=True)
    entries = []
    for spec in FILES:
        url = f"{ARCHIVE}/{spec['figure']}/v20210809/{spec['panel']}/{spec['path']}"
        with urllib.request.urlopen(url, timeout=120) as response:
            data = response.read()
        digest = hashlib.sha256(data).hexdigest()
        if digest != PINNED[spec["path"]]:
            sys.exit(f"{url}: SHA-256 is {digest}, expected {PINNED[spec['path']]}")
        (out / spec["path"]).write_bytes(data)
        figure = FIGURES[spec["figure"]]
        entry = {"path": spec["path"], "bytes": len(data), "sha256": digest}
        if "scenario" in spec:
            entry["scenario"] = spec["scenario"]
        entry |= {
            "title": spec["title"],
            "description": spec["description"],
            "source": {"url": url, "doi": figure["doi"], "version": "v20210809", "retrieved": "2027-01-01"},
            "licence": LICENCE,
            "attribution": figure["attribution"],
            "modified": False,
        }
        entries.append(entry)
    manifest = {
        "pack": "ar6-warming",
        "format": 1,
        "description": "Global warming relative to 1850-1900 as assessed by IPCC AR6 Working Group I for five SSP scenarios.",
        "assessment": {"report": REPORT, "as_of": "2021-08-09", "baseline": {"from": 1850, "to": 1900}},
        "licence_note": "Each source directory in the archive holds a License.txt that reads: 'This work is licensed under a "
        "Creative Commons Attribution 4.0 International License.' It asks that the report be cited as well as the data.",
        "built_by": "pipeline/build_ar6_warming_pack.py",
        "files": entries,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{out}: {len(entries)} files, checksums match")


if __name__ == "__main__":
    main()
