"""The datasets behind the scenario pack, and the licence each one states.

fair-calibrate v1.4.1 is published under CC BY 4.0, but it is itself compiled
from other datasets, some of them under stricter terms. ``build_pack.py``
writes these records into ``packs/scenarios/manifest.json`` and labels each
file with the strictest licence among the datasets whose values it contains.

Which dataset feeds which file was read from the upstream scripts in
``fair_calibrate.zip`` (``input/fair-2.1.3/v1.4/all-2022/calibration/``) and,
where noted, checked against the numbers. Licence statements were read from the
DOI record or the publisher's page on the date in ``RETRIEVED``. ``NOASSERTION``
(the SPDX term) with ``status: unresolved`` means that no standard licence was
found. It does not mean that redistribution is refused.
"""

from __future__ import annotations

RETRIEVED = "2027-01-01"


def _datacite(doi: str) -> str:
    return f"https://api.datacite.org/dois/{doi}"


def _dataset(name, version, doi, spdx, statement, *, evidence=None, url=None, note=None):
    record = {
        "name": name,
        "version": version,
        "doi": doi,
        "url": url or f"https://doi.org/{doi}",
        "licence": {
            "spdx": spdx,
            "status": "unresolved" if spdx == "NOASSERTION" else "stated",
            "statement": statement,
            "evidence": evidence or _datacite(doi),
        },
        "retrieved": RETRIEVED,
    }
    if doi is None:
        del record["doi"]
    if note:
        record["note"] = note
    return record


_BY = "Creative Commons Attribution 4.0 International"
_BY_SA = "Creative Commons Attribution Share Alike 4.0 International"

UPSTREAMS = {
    "rcmip": _dataset(
        "Reduced Complexity Model Intercomparison Project (RCMIP) protocol",
        "5.1.0",
        "10.5281/zenodo.4589756",
        "CC-BY-SA-4.0",
        _BY_SA,
        note="The scenarios are harmonised from "
        "data/emissions/rcmip-5-1-0-corrected-nox.csv in fair_calibrate.zip, "
        "an edited copy of this file.",
    ),
    "bb4cmip6": _dataset(
        "Biomass burning emissions for CMIP6 (BB4CMIP)",
        "1.2",
        "10.22033/ESGF/input4MIPs.1117",
        "CC-BY-SA-4.0",
        _BY_SA,
    ),
    "gfed": _dataset(
        "Global Fire Emissions Database",
        "4.1s (2017 onwards marked beta)",
        None,
        "NOASSERTION",
        "GFED data are freely available and proper citation is sufficient.",
        url="https://www.globalfiredata.org/",
        evidence="https://www.globalfiredata.org/faq.html",
        note="No named licence on the distributor's pages. The archived copy, "
        "doi:10.3334/ORNLDAAC/1293, has no rights field in its DOI record.",
    ),
    "gcb": _dataset(
        "Global Carbon Budget 2023",
        "2023",
        "10.18160/GCP-2023",
        "NOASSERTION",
        "The use of data is conditional on citing the original data sources.",
        note="Terms of its own, no named licence; excerpt, the record adds that "
        "co-authorship may need to be considered in some cases. The 2025 and "
        "2026 editions are CC BY 4.0.",
    ),
    "primap-hist": _dataset(
        "PRIMAP-hist",
        "2.5",
        "10.5281/zenodo.10006301",
        "CC-BY-4.0",
        _BY,
        note="Later releases (2.7, 2.8) are CC BY-NC-SA 4.0, which "
        "this project does not accept.",
    ),
    "ceds": _dataset(
        "Community Emissions Data System (CEDS)",
        "v_2021_04_21",
        "10.5281/zenodo.4741285",
        "CC-BY-4.0",
        _BY,
    ),
    "covid-blip": _dataset(
        "COVID-19 emissions reductions (Forster et al. 2020, Lamboll et al. 2021)",
        "not stated by fair-calibrate",
        "10.5281/zenodo.3957826",
        "CC-BY-4.0",
        _BY,
    ),
    "igcc-2022": _dataset(
        "Indicators of Global Climate Change 2022",
        "v2023.06.02",
        "10.5281/zenodo.8000192",
        "CC-BY-4.0",
        "Data are provided under the CC-BY 4.0 Licence",
        evidence="https://doi.org/10.5194/essd-15-2295-2023",
        note="Its warming series averages four datasets, one of which (Berkeley "
        "Earth) is offered under CC BY-NC 4.0. The concentration networks it "
        "compiles were not traced further.",
    ),
    "ar6-annex-iii": _dataset(
        "IPCC AR6 WGI Annex III, forcing time series",
        "AR6 WGI",
        "10.5281/zenodo.5705391",
        "CC-BY-4.0",
        _BY,
    ),
    "solaris-heppa": _dataset(
        "SOLARIS-HEPPA solar forcing for CMIP6",
        "3.2",
        "10.22033/ESGF/input4MIPs.1122",
        "CC-BY-SA-4.0",
        _BY_SA,
    ),
    "satire-m": _dataset(
        "PMIP4 solar irradiance reconstruction, SATIRE-M from carbon-14",
        "SSI_14C_cycle_yearly_cmip_v20160613_fc",
        None,
        "NOASSERTION",
        "No licence statement found; the distributor's site did not answer.",
        url="https://doi.org/10.5194/gmd-10-4005-2017",
        evidence="https://doi.org/10.5281/zenodo.5211358",
        note="The URL is the paper that describes the PMIP4 forcing. The evidence "
        "link is the AR6 Chapter 7 code that reads the file.",
    ),
    "holvol": _dataset(
        "HolVol volcanic sulfur injections and aerosol optical depth",
        "1.0",
        "10.1594/PANGAEA.928646",
        "CC-BY-4.0",
        _BY,
    ),
    "cmip6-strat-aerosol": _dataset(
        "CMIP6 stratospheric aerosol, IACETH-SAGE3lambda",
        "3.0.0",
        "10.22033/ESGF/input4MIPs.1681",
        "NOASSERTION",
        "unknown",
        note="The rights field of the DOI record reads 'unknown'.",
    ),
    "glossac": _dataset(
        "GloSSAC stratospheric aerosol, with OMPS LP from 2013",
        "2.2",
        "10.5067/GloSSAC-L3-V2.2",
        "NOASSERTION",
        "No rights field in the DOI record.",
        note="NASA data products. The catalogue page that would state the terms "
        "could not be opened.",
    ),
}


def use(ref: str, relation: str, text: str) -> dict:
    """One link from a pack file to a dataset.

    ``values``: the file holds that dataset's numbers, copied, rescaled, split
    or blended. ``fitted``: parameters were estimated against the dataset, and
    none of its numbers are in the file.
    """
    if ref not in UPSTREAMS or relation not in ("values", "fitted"):
        raise ValueError(f"bad upstream link: {ref}, {relation}")
    return {"ref": ref, "relation": relation, "use": text}


_BURNING = "CH4, N2O and the seven short-lived species"

HISTORY = [
    use("rcmip", "values", "Shares that split PRIMAP-hist's HFC and PFC totals into "
        "20 species (ratios match the RCMIP file to 1e-12)"),
    use("bb4cmip6", "values", f"Biomass burning before 1997: {_BURNING}"),
    use("gfed", "values", f"Biomass burning from 1997: {_BURNING}"),
    use("gcb", "values", "CO2 from fossil fuels and industry, and from land use"),
    use("primap-hist", "values", "CH4, N2O, SF6, NF3, and the HFC and PFC totals"),
    use("ceds", "values", "Short-lived species to 2019, apart from burning"),
    use("covid-blip", "values", "Short-lived species 2020 to 2022, as ratios on CEDS"),
    use("igcc-2022", "values", "18 ozone-depleting and other halogenated gases, "
        "inverted from concentrations"),
]

SCENARIO = [
    use("rcmip", "values", "The scenario itself, all species"),
    *(
        use(u["ref"], "values", "The 2022 level that the scenario is harmonised to")
        for u in HISTORY
        if u["ref"] != "rcmip"
    ),
]

FORCING = [
    use("ar6-annex-iii", "values", "solar_erf: the AR6 series, moved by one year "
        "and by a constant"),
    use("solaris-heppa", "values", "solar_erf: what AR6 built its series from, recent "
        "and future years"),
    use("satire-m", "values", "solar_erf: what AR6 built its series from, past years"),
    use("igcc-2022", "values", "volcanic_erf to 2022, moved by one year"),
    use("holvol", "values", "volcanic_erf: an input of the IGCC series, to 1900"),
    use("cmip6-strat-aerosol", "values", "volcanic_erf: an input of the IGCC series, "
        "1850 to 2014"),
    use("glossac", "values", "volcanic_erf: an input of the IGCC series, from 1979"),
]

SPECIES_TABLE = [
    use("bb4cmip6", "values", "Burning part of the 1750 baseline emissions of CH4, "
        "N2O and the seven short-lived species"),
    use("primap-hist", "values", "1750 baseline emissions of CH4 and N2O"),
    use("ceds", "values", "1750 baseline emissions of the seven short-lived species"),
    use("igcc-2022", "values", "1750 baseline emissions of seven halogenated gases, "
        "inverted from concentrations"),
    use("rcmip", "fitted", "Methane lifetime and its chemical sensitivities"),
]

POSTERIOR = [
    use("igcc-2022", "fitted", "Warming, heat uptake and CO2 concentration constraints"),
    use("rcmip", "fitted", "Emissions the prior ensemble was run with"),
]

LICENCE_NOTE = {
    "emissions": (
        "The direct source, fair-calibrate v1.4.1, states CC BY 4.0. It contains "
        "values adapted from RCMIP v5.1.0 and from the CMIP6 biomass burning "
        "dataset, both of which state CC BY-SA 4.0, so this file is labelled with "
        "the stricter licence. No named licence was found for two other inputs, "
        "GFED4.1s and the Global Carbon Budget 2023; both ask for citation."
    ),
    "forcing": (
        "The direct source, fair-calibrate v1.4.1, states CC BY 4.0. Its solar "
        "series derives from the CMIP6 solar forcing dataset, which states "
        "CC BY-SA 4.0, so this file is labelled with the stricter licence. No "
        "licence was found for the PMIP4 solar reconstruction or for two aerosol "
        "records behind the volcanic series."
    ),
    "species": (
        "Table structure and defaults: FaIR, Apache-2.0. Calibrated values: "
        "fair-calibrate v1.4.1, which states CC BY 4.0. Nine of its 1750 baseline "
        "emissions include the CMIP6 biomass burning dataset, which states "
        "CC BY-SA 4.0, so the calibrated part is labelled with the stricter "
        "licence."
    ),
    "posterior": (
        "Unmodified copy under the licence its publisher states. The parameters "
        "were fitted to the datasets listed under upstream and to CMIP6 model "
        "output, but hold none of their values. Whether a fit carries the terms "
        "of what it was fitted to has not been decided here."
    ),
}


def provenance(links: list[dict], note: str) -> dict:
    """The manifest fields shared by every file built from ``links``."""
    fields = {
        "licence_stated_by_source": "CC-BY-4.0",
        "licence_note": LICENCE_NOTE[note],
        "upstream": links,
    }
    unresolved = [
        link["ref"]
        for link in links
        if link["relation"] == "values"
        and UPSTREAMS[link["ref"]]["licence"]["status"] == "unresolved"
    ]
    if unresolved:
        fields["licence_status"] = "unresolved"
        fields["licence_unresolved_for"] = unresolved
    return fields
