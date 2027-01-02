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

# Only these release and record pairs have had their lineage checked against
# the projection script and the terms below. A compatible file layout alone
# does not imply that its upstream datasets, attribution or licences match.
REVIEWED_SSP = {("1.4.1", "10566813", "4589756")}


def require_reviewed_sources(config: dict) -> None:
    release = (config["version"], config["record"], config["rcmip"]["record"])
    if release not in REVIEWED_SSP:
        raise ValueError("no reviewed upstream terms for these calibration and RCMIP records")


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
    "cmip6-ghg": _dataset(
        "Historical greenhouse gas concentrations for CMIP6 (UoM-CMIP)",
        "1.2.0",
        "10.22033/ESGF/input4MIPs.1118",
        "CC-BY-SA-4.0",
        _BY_SA,
        note="Reaches the pack through data/concentrations/"
        "ghg_concentrations_1750-2022.csv in fair_calibrate.zip, which "
        "fair-calibrate takes from IGCC. Identified by comparing numbers: many "
        "early values there equal the historical concentrations republished in "
        "RCMIP v5.1.0 to better than 1e-6.",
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
        note="This is the release the calibration used. Releases 2.7 and 2.8 are "
        "CC BY-NC-SA 4.0, which this project may use if labelled non-commercial "
        "and share-alike.",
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
        "Earth) is offered under CC BY-NC 4.0. Many of its early minor-gas "
        "concentrations are the CMIP6 ones (cmip6-ghg, CC BY-SA 4.0). The "
        "measurement networks it compiles were not traced further.",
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

# fair-calibrate script 11 fits one factor per species so that the emissions
# reproduce the observed 2019 concentration, and script 12 multiplies the whole
# history by it. The factors are in calibrations/emissions_scalings.csv.
_SCALING = (
    "One scale factor per species, fitted so that the emissions reproduce the "
    "observed 2019 concentration. It multiplies every gas except CO2, CH4 and the "
    "short-lived species: N2O by 1.08, CF4 by 1.34, HFC-32 by 1.90, NF3 by 7.45"
)
_SCALING_START = (
    "The same scale factors, which start from the 1750 concentration; for CF4 and "
    "several other gases that is the CMIP6 value"
)

HISTORY = [
    use("rcmip", "values", "Shares that split PRIMAP-hist's HFC and PFC totals into "
        "20 species. Each species is then multiplied by its own scale factor (see "
        "igcc-2022), so ratios between species are a constant multiple of RCMIP's, "
        "not equal to them"),
    use("bb4cmip6", "values", f"Biomass burning before 1997: {_BURNING}"),
    use("gfed", "values", f"Biomass burning from 1997: {_BURNING}"),
    use("gcb", "values", "CO2 from fossil fuels and industry, and from land use"),
    use("primap-hist", "values", "CH4 as published, apart from burning; N2O, SF6, "
        "NF3, and the HFC and PFC totals before the scale factors"),
    use("ceds", "values", "Short-lived species to 2019, apart from burning"),
    use("covid-blip", "values", "Short-lived species 2020 and 2021, as ratios on CEDS"),
    use("igcc-2022", "values", "18 ozone-depleting and other halogenated gases, "
        "inverted from concentrations"),
    use("cmip6-ghg", "values", "The early concentrations behind 16 of those 18 gases "
        "(all but HCFC-141b and CHCl3), mostly to about 1980; CH3Cl and CH3Br to "
        "1994, CH2Cl2 to 2003"),
    use("igcc-2022", "fitted", _SCALING),
    use("cmip6-ghg", "fitted", _SCALING_START),
]

# Harmonisation ties a scenario to the 2022 level only, so datasets used for
# earlier years alone (the CMIP6 burning and concentrations) are not in it.
SCENARIO = [
    use("rcmip", "values", "The scenario itself, all species, and the shares that "
        "split the 2022 HFC and PFC totals"),
    use("gfed", "values", f"2022 level, biomass burning: {_BURNING}"),
    use("gcb", "values", "2022 level, CO2"),
    use("primap-hist", "values", "2022 level, CH4 as published, apart from burning; "
        "N2O, SF6, NF3, and the HFC and PFC totals before the scale factors"),
    use("ceds", "values", "2022 level, short-lived species apart from burning: the "
        "2019 emissions that the 2022 ratios multiply"),
    use("covid-blip", "values", "2022 level, short-lived species: ratios on CEDS"),
    use("igcc-2022", "values", "2022 level, 18 ozone-depleting and other halogenated "
        "gases, inverted from concentrations"),
    use("igcc-2022", "fitted", "2022 level. " + _SCALING),
    use("cmip6-ghg", "fitted", "2022 level. " + _SCALING_START),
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

# The fitted values are the ``historical_best`` rows of CH4_lifetime.csv,
# landuse_scale_factor.csv and lapsi_scale_factor.csv (scripts 14, 15 and 16).
# Script 14 also tunes to RCMIP, but that result is not the row used here.
SPECIES_TABLE = [
    use("bb4cmip6", "values", "Burning part of the 1750 baseline emissions of CH4, "
        "N2O and the seven short-lived species"),
    use("primap-hist", "values", "1750 baseline emissions of CH4 and N2O, without the "
        "scale factor that emissions_historical.csv applies to N2O"),
    use("ceds", "values", "1750 baseline emissions of the seven short-lived species"),
    use("igcc-2022", "values", "1750 baseline emissions of seven halogenated gases, "
        "inverted from concentrations, without the scale factors"),
    use("cmip6-ghg", "values", "The 1750 concentrations behind four of those seven "
        "(CCl4, CH3Cl, CH3Br, Halon-1211)"),
    use("igcc-2022", "fitted", "Methane lifetime and its sensitivities: "
        "concentrations and warming, 1750 to 2022"),
    use("cmip6-ghg", "fitted", "Methane lifetime: early concentrations of halogenated "
        "gases"),
    use("primap-hist", "fitted", "Methane lifetime: CH4 emissions"),
    use("ceds", "fitted", "Methane lifetime: NOx and VOC emissions. Snow-albedo "
        "factor: BC emissions in 1750 and 2019"),
    use("covid-blip", "fitted", "Methane lifetime: NOx and VOC emissions, 2020 to 2022"),
    use("bb4cmip6", "fitted", "Methane lifetime: burning before 1997. Snow-albedo "
        "factor: BC from burning in 1750"),
    use("gfed", "fitted", "Methane lifetime: burning from 1997. Snow-albedo factor: "
        "BC from burning in 2019"),
    use("gcb", "fitted", "Land-use factor: -0.2 W m-2 over the sum of land-use CO2 "
        "emissions, 1750 to 2019"),
]

# The prior ensemble was run from 1750 to 2101 with the emissions and the forcing
# in this pack, then weighted against observations to 2022, so every dataset
# behind those files is behind the fit too.
_RUN = "Prior ensemble runs: "
POSTERIOR = [
    use("igcc-2022", "fitted", "Warming, heat uptake and CO2 concentration "
        "constraints. " + _RUN + "halogenated gas emissions, emission scale factors "
        "and volcanic forcing. Aerosol and ozone priors: concentrations"),
    use("gcb", "fitted", _RUN + "CO2 emissions to 2022"),
    use("primap-hist", "fitted", _RUN + "CH4, N2O and fluorinated gas emissions to 2022"),
    use("ceds", "fitted", _RUN + "short-lived species to 2019. Aerosol and ozone "
        "priors: the same emissions"),
    use("covid-blip", "fitted", _RUN + "short-lived species, 2020 to 2022"),
    use("bb4cmip6", "fitted", _RUN + "biomass burning before 1997"),
    use("gfed", "fitted", _RUN + "biomass burning from 1997"),
    use("cmip6-ghg", "fitted", _RUN + "halogenated gas emissions, early years"),
    use("rcmip", "fitted", _RUN + "emissions after 2022, and the split of HFCs and "
        "PFCs before. Aerosol-cloud prior: SO2, BC and OC emissions"),
    *(use(link["ref"], "fitted", _RUN + link["use"]) for link in FORCING
      if link["ref"] != "igcc-2022"),
]

LICENCE_NOTE = {
    "history": (
        "The direct source, fair-calibrate v1.4.1, states CC BY 4.0. It contains "
        "values adapted from RCMIP v5.1.0 and from the CMIP6 biomass burning and "
        "greenhouse gas concentration datasets, all of which state CC BY-SA 4.0, so "
        "this file is labelled with the stricter licence. No named licence was "
        "found for two other inputs, GFED4.1s and the Global Carbon Budget 2023; "
        "both ask for citation."
    ),
    "scenario": (
        "The direct source, fair-calibrate v1.4.1, states CC BY 4.0. The scenario is "
        "adapted from RCMIP v5.1.0, which states CC BY-SA 4.0, so this file is "
        "labelled with the stricter licence. No named licence was found for two "
        "inputs of its 2022 level, GFED4.1s and the Global Carbon Budget 2023; both "
        "ask for citation."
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
        "emissions include the CMIP6 biomass burning dataset and four derive from "
        "the CMIP6 greenhouse gas concentrations. Both state CC BY-SA 4.0, so the "
        "calibrated part is labelled with the stricter licence."
    ),
    "posterior": (
        "Unmodified copy under the licence its publisher states. The parameters "
        "were fitted, directly or through the prior ensemble runs, to the datasets "
        "listed under upstream, and to CMIP6 model output and AR6 assessed ranges "
        "that are not listed, but hold none of their values. Four of the listed "
        "datasets state CC BY-SA 4.0 and five have no named licence. Whether a fit "
        "carries the terms of what it was fitted to has not been decided here."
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
