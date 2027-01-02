"""The datasets that are mirrored, their terms as read on the publisher's own pages, and those left out.

`found` quotes or closely describes what the page at `foundAt` said on the date
in `checked`. Read the page again before changing either. `spdx` is written as
docs/features/data-licences.md says, which also has the rule on what may be
committed. A dataset that is not in the pack goes into EXCLUDED with the reason.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import parsers as p

CHECKED = "2027-01-01"

BERKELEY = "https://berkeleyearth.org/data/"
NCEI = "https://www.ncei.noaa.gov/products/land-based-station/noaa-global-temp"
GISTEMP = "https://data.giss.nasa.gov/gistemp/"
NO_STATEMENT = {
    "spdx": "LicenseRef-US-Government-no-statement",
    "name": "US Government work, no licence statement",
    "checked": "2027-01-02",
}

CC_BY = {"spdx": "CC-BY-4.0", "name": "Creative Commons Attribution 4.0 International", "url": "https://creativecommons.org/licenses/by/4.0/"}
US_GOV = {"spdx": "LicenseRef-US-public-domain", "name": "Public domain (United States government work)", "url": "https://gml.noaa.gov/about/disclaimer.html"}
NOAA_SERVERS = (
    "NOAA's disclaimer: \"The information on government servers are in the public domain, unless specifically annotated otherwise, and may be "
    "used freely by the public\", provided it is not claimed as one's own, does not imply endorsement, and is not modified and then presented "
    "as official government material."
)
GML = "https://gml.noaa.gov/webdata/ccgg/trends/"
HADCRUT5 = "https://www.metoffice.gov.uk/hadobs/hadcrut5/"
IGCC_TAG = "IGCC-2025a"
IGCC = f"https://raw.githubusercontent.com/ClimateIndicator/data/{IGCC_TAG}/data/base/"
IGCC_LICENCE = CC_BY | {
    "found": "The repository's LICENSE file is the text of Creative Commons Attribution 4.0 International.",
    "foundAt": f"https://github.com/ClimateIndicator/data/blob/{IGCC_TAG}/LICENSE",
}
IGCC_CITATION = (
    "Forster, P. M. et al. (2026). Indicators of Global Climate Change 2025. Earth System Science Data, 18, 3889. "
    "Data: Smith, C. et al., https://doi.org/10.5281/zenodo.7883757"
)


@dataclass(frozen=True)
class Page:
    """
    A file whose name changes with each release: take the newest match of
    `pattern` on `listing`, by the numbers in it. The match is the link, or, if
    the pattern has a group, what replaces {} in `url`.
    """

    listing: str
    pattern: str
    url: str = "{}"


@dataclass(frozen=True)
class Cited:
    """Where the publisher states a release's year. {release} in `pattern` is the release that was fetched; the group is the year."""

    page: str
    pattern: str


@dataclass(frozen=True)
class Source:
    id: str
    indicator: str
    title: str
    publisher: str
    homepage: str
    version: str
    files: dict[str, str | Page]
    parse: Callable
    unit: str
    # What the values are relative to, in words; baseline_years if it is a mean over years that the file covers.
    baseline: str
    uncertainty: str
    licence: dict
    # {retrieved} and {retrieved_year} are the date of the download, {release} what
    # `version_from` found, {year} what `cited` found. Nothing that changes with a
    # release is written out here.
    citation: str
    transformation: str
    limits: dict
    baseline_years: tuple[int, int] | None = None
    # A group in `version_from`'s match against this file's URL or text replaces {} in `version`.
    version_from: tuple[str, str] | None = None
    cited: Cited | None = None
    # The newest full year may be this many years before the year of the download;
    # older means the file is no longer updated. None: a series that has ended.
    max_lag: int | None = 2
    note: str = ""
    limits_gaps: tuple[int, ...] = field(default=())
    digits: int = 4


SOURCES: list[Source] = [
    Source(
        id="temperature-hadcrut5",
        indicator="temperature",
        title="HadCRUT5 analysis",
        publisher="Met Office Hadley Centre and Climatic Research Unit",
        homepage=HADCRUT5,
        version="{}",
        version_from=("annual", r"/HadCRUT\.(\d+(?:\.\d+)+)/"),
        # Superseded releases stay online and are no longer updated, so the current one is read from the home page.
        files={
            name: Page(
                HADCRUT5,
                r'href="data/HadCRUT\.(\d+(?:\.\d+)+)/download\.html"',
                HADCRUT5 + f"data/HadCRUT.{{}}/analysis/diagnostics/HadCRUT.{{}}.analysis.summary_series.global.{name}.csv",
            )
            for name in ("annual", "monthly")
        },
        # The terms ask for the year of first publication.
        cited=Cited(HADCRUT5, r"updated to HadCRUT\.{release} on \d+/\d+/(\d{{4}})"),
        parse=p.hadcrut5,
        unit="°C",
        baseline="1961–1990 mean",
        baseline_years=(1961, 1990),
        uncertainty="95% confidence limits, as published",
        licence={
            "spdx": "OGL-UK-3.0",
            "name": "Open Government Licence v3.0",
            "url": "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
            "found": "\"HadCRUT5 is subject to Crown copyright protection and is provided under the Open Government License v3.\" An acknowledgement is required.",
            "foundAt": "https://www.metoffice.gov.uk/hadobs/hadcrut5/terms_and_conditions.html",
        },
        citation=(
            "HadCRUT.{release} data were obtained from http://www.metoffice.gov.uk/hadobs/hadcrut5 on {retrieved} and are © British Crown Copyright, "
            "Met Office {year}, provided under an Open Government License, http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/. "
            "Morice, C. P. et al. (2021). An updated assessment of near-surface temperature change from 1850: the HadCRUT5 dataset. "
            "J. Geophys. Res. Atmospheres, https://doi.org/10.1029/2019JD032361"
        ),
        transformation="Annual means and limits copied, rounded to 4 decimals. The monthly file is used only to count the months in the running year.",
        limits={"first": 1850, "minimum": -1.5, "maximum": 3},
    ),
    Source(
        id="temperature-igcc",
        indicator="temperature",
        title="IGCC multi-dataset mean",
        publisher="Indicators of Global Climate Change",
        homepage="https://github.com/ClimateIndicator/data",
        version=IGCC_TAG,
        files={"annual": IGCC + "global_mean_temperatures/annual_averages.csv"},
        parse=p.igcc_temperature,
        unit="°C",
        baseline="1850–1900 mean",
        baseline_years=(1850, 1900),
        uncertainty="None in this file",
        licence=IGCC_LICENCE,
        citation=IGCC_CITATION,
        transformation="Annual means copied.",
        limits={"first": 1850, "minimum": -1.5, "maximum": 3},
        note="An average of several published datasets, HadCRUT5 among them, so it is not a further independent estimate.",
    ),
    Source(
        id="temperature-era5",
        indicator="temperature",
        title="ERA5",
        publisher="Copernicus Climate Change Service, implemented by ECMWF",
        homepage="https://pulse.climate.copernicus.eu/",
        version="ERA5, Climate Pulse daily series of {}",
        version_from=("daily", r"# Last updated: (.+)"),
        files={"daily": "https://sites.ecmwf.int/data/climatepulse/data/series/era5_daily_series_2t_global.csv"},
        parse=p.era5_daily,
        unit="°C",
        baseline="1991–2020 mean",
        baseline_years=(1991, 2020),
        uncertainty="None in this file",
        licence=CC_BY
        | {
            "found": "The ERA5 dataset page gives the licence as \"CC-BY licence\" and its metadata as CC-BY-4.0. Climate Pulse requires \"clear and visible attribution to the Copernicus programme\".",
            "foundAt": "https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels",
        },
        citation=(
            "Contains modified Copernicus Climate Change Service information {retrieved_year}: ERA5 global mean 2 m temperature from Climate Pulse, C3S/ECMWF, "
            "retrieved {retrieved}. Hersbach, H. et al., ERA5 hourly data on single levels from 1940 to present, https://doi.org/10.24381/cds.adbb2d47"
        ),
        transformation="Annual mean of the published daily anomalies (not the temperatures). Only complete months with final values are used.",
        limits={"first": 1940, "minimum": -1.5, "maximum": 3},
    ),
    Source(
        id="temperature-jma",
        indicator="temperature",
        title="JMA global temperature",
        publisher="Japan Meteorological Agency",
        homepage="https://ds.data.jma.go.jp/tcc/tcc/products/gwp/temp/ann_wld.html",
        version="No release number; taken as retrieved",
        files={"annual": "https://ds.data.jma.go.jp/tcc/tcc/products/gwp/temp/list/csv/year_wld.csv"},
        parse=p.jma_temperature,
        unit="°C",
        baseline="1991–2020 mean",
        baseline_years=(1991, 2020),
        uncertainty="None in this file",
        licence={
            "spdx": "LicenseRef-Japan-PDL-1.0",
            "name": "Public Data License (Version 1.0), Japan",
            "url": "https://www.digital.go.jp/resources/open_data/public_data_license_v1.0",
            "found": "Website content \"may be used in accordance with the terms and conditions of use stipulated in Public Data License (Version 1.0)\"; the source must be cited and edits stated. The notice says the terms are compatible with CC BY 4.0.",
            "foundAt": "https://www.jma.go.jp/jma/en/copyright.html",
        },
        citation=(
            "Based on \"Annual Anomalies of Global Average Surface Temperature\" (Japan Meteorological Agency), "
            "https://ds.data.jma.go.jp/tcc/tcc/products/gwp/temp/ann_wld.html, retrieved {retrieved}, edited."
        ),
        transformation="Global column copied (published to 2 decimals). A value marked * is JMA's preliminary one and is kept as incomplete.",
        limits={"first": 1891, "minimum": -1.5, "maximum": 3},
    ),
    Source(
        id="temperature-berkeley",
        indicator="temperature",
        title="Berkeley Earth high-resolution global mean (beta)",
        publisher="Berkeley Earth",
        homepage=BERKELEY,
        version="BEST-HR beta, land analysis {}",
        version_from=("annual", r"The land analysis was run on ([^\r\n]+)"),
        files={"annual": "https://storage.googleapis.com/berkeley-earth-temperature-hr/global/Global_TAVG_annual.txt"},
        parse=p.berkeley_earth,
        unit="°C",
        baseline="1951–1980 mean",
        baseline_years=(1951, 1980),
        uncertainty="95% interval for statistical and spatial undersampling and ocean biases",
        licence={
            "spdx": "CC-BY-NC-4.0",
            "name": "Creative Commons Attribution-NonCommercial 4.0 International",
            "url": "https://creativecommons.org/licenses/by-nc/4.0/",
            "found": "For non-commercial use only. Credit Berkeley Earth and refer to www.berkeleyearth.org.",
            "foundAt": BERKELEY,
            "checked": "2027-01-02",
        },
        citation=(
            "Berkeley Earth, https://www.berkeleyearth.org/. Rohde, R. A., Calvert, B., and Hausfather, Z. (2026). "
            "Berkeley Earth Surface Temperature - High-Resolution (BEST-HR): a 0.25° Global Gridded Temperature Data Set "
            "for Climate Monitoring. Earth Syst. Sci. Data Discuss., preprint in review, https://doi.org/10.5194/essd-2026-412."
        ),
        transformation="Annual global anomaly from the summary. Limits are the value minus and plus its reported annual uncertainty.",
        note="The publisher ended updates to the older one-degree summary in 2025. This replacement uses air temperature above sea ice. It is a beta release and may change during review.",
        limits={"first": 1850, "minimum": -1.5, "maximum": 3},
    ),
    Source(
        id="temperature-noaaglobaltemp",
        indicator="temperature",
        title="NOAAGlobalTemp",
        publisher="NOAA National Centers for Environmental Information",
        homepage=NCEI,
        version="NOAAGlobalTemp 6.1.0, release {}",
        version_from=("annual", r"v6\.1\.0\.(\d{6})\.asc$"),
        files={"annual": Page("https://www.ncei.noaa.gov/data/noaa-global-surface-temperature/v6.1/access/timeseries/", p.NOAA_GLOBAL_ANNUAL_LINK)},
        parse=p.noaa_global_temp,
        unit="°C",
        baseline="1991–2020 mean",
        baseline_years=(1991, 2020),
        uncertainty="No annual uncertainty in this series",
        licence=NO_STATEMENT | {
            "url": NCEI,
            "foundAt": NCEI,
            "found": "No licence statement found. The version 6.1.0 page asks for a citation naming the subset used.",
        },
        citation=(
            "Huang, B., X. Yin, M. J. Menne, R. Vose. NOAA Global Surface Temperature Dataset (NOAAGlobalTemp), "
            "Version 6.1.0 [global land and ocean, 90°S–90°N, annual]. NOAA National Centers for Environmental Information. "
            "https://doi.org/10.25921/vvaa-wq11. Accessed {retrieved}."
        ),
        transformation="Annual global land and ocean anomalies copied at six decimal places. The final month in the release name dates the running year.",
        limits={"first": 1850, "minimum": -1.5, "maximum": 3},
        digits=6,
    ),
    Source(
        id="temperature-gistemp",
        indicator="temperature",
        title="NASA GISTEMP v4",
        publisher="NASA Goddard Institute for Space Studies",
        homepage=GISTEMP,
        version="GISTEMP v4",
        files={"annual": GISTEMP + "tabledata_v4/GLB.Ts+dSST.csv"},
        parse=p.gistemp,
        unit="°C",
        baseline="1951–1980 mean",
        baseline_years=(1951, 1980),
        uncertainty="No annual uncertainty in this table",
        licence=NO_STATEMENT | {
            "url": GISTEMP,
            "foundAt": GISTEMP,
            "found": "No data licence statement found. GISS asks for citations of the dated page and the 2024 uncertainty paper.",
        },
        citation=(
            "GISTEMP Team, {year}. GISS Surface Temperature Analysis (GISTEMP), version 4. NASA Goddard Institute for Space Studies. "
            "Dataset accessed {retrieved} at https://data.giss.nasa.gov/gistemp/. "
            "Lenssen, N., G. A. Schmidt, M. Hendrickson, P. Jacobs, M. Menne, and R. Ruedy (2024). "
            "A GISTEMPv4 observational uncertainty ensemble. J. Geophys. Res. Atmos., 129, e2023JD040179. "
            "https://doi.org/10.1029/2023JD040179."
        ),
        cited=Cited(GISTEMP, r"GISTEMP Team,\s*(\d{{4}}):"),
        transformation="Complete years use the published J-D column. A partial year is the mean of its published months, rounded to four decimals.",
        limits={"first": 1880, "minimum": -1.5, "maximum": 3},
    ),
    Source(
        id="co2-noaa-global",
        indicator="co2",
        title="NOAA global mean",
        publisher="NOAA Global Monitoring Laboratory",
        homepage="https://gml.noaa.gov/ccgg/trends/global.html",
        version="File of {}",
        version_from=("annual", r"# File Creation: (.+)"),
        files={"annual": GML + "co2/co2_annmean_gl.csv"},
        parse=p.noaa_gml,
        unit="ppm",
        baseline="None: mole fraction in dry air (WMO X2019 scale)",
        uncertainty="One standard deviation, as published",
        licence=US_GOV | {"found": NOAA_SERVERS + " The file itself says the data are \"made freely available to the public and the scientific community\".", "foundAt": "https://gml.noaa.gov/about/disclaimer.html"},
        citation="Lan, X., NOAA/GML, Trends in atmospheric carbon dioxide, global annual means (gml.noaa.gov/ccgg/trends/). Accessed {retrieved}.",
        transformation="Annual means copied; the range is the mean plus and minus the published uncertainty.",
        limits={"first": 1979, "minimum": 300, "maximum": 600},
    ),
    Source(
        id="co2-noaa-mauna-loa",
        indicator="co2",
        title="NOAA Mauna Loa",
        publisher="NOAA Global Monitoring Laboratory",
        homepage="https://gml.noaa.gov/ccgg/trends/",
        version="File of {}",
        version_from=("annual", r"# File Creation: (.+)"),
        files={"annual": GML + "co2/co2_annmean_mlo.csv"},
        parse=p.noaa_gml,
        unit="ppm",
        baseline="None: mole fraction in dry air (WMO X2019 scale)",
        uncertainty="One standard deviation, as published",
        # Scripps's terms are quoted under co2-scripps-mauna-loa.
        licence={
            "spdx": "LicenseRef-US-public-domain AND CC-BY-4.0",
            "name": "Public domain (United States government work); values to April 1974 CC BY 4.0 (Scripps)",
            "url": "https://gml.noaa.gov/about/disclaimer.html",
            "found": NOAA_SERVERS
            + " The file itself says the data are \"made freely available to the public and the scientific community\", and that those from March 1958 "
            "through April 1974 \"were obtained from the Scripps website (scrippsco2.ucsd.edu)\". Scripps licenses the data on that website under "
            "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), with credit to the Scripps Institution of Oceanography at UC San Diego.",
            "foundAt": "https://gml.noaa.gov/about/disclaimer.html",
        },
        citation="Lan, X., NOAA/GML (gml.noaa.gov/ccgg/trends/) and Keeling, R., Scripps Institution of Oceanography (scrippsco2.ucsd.edu/). Accessed {retrieved}.",
        transformation="Annual means copied; the range is the mean plus and minus the published uncertainty.",
        limits={"first": 1959, "minimum": 300, "maximum": 600},
        note="One site, not a global mean. Values to April 1974 are from Scripps, so the two Mauna Loa records are not independent before then.",
    ),
    Source(
        id="co2-scripps-mauna-loa",
        indicator="co2",
        title="Scripps Mauna Loa",
        publisher="Scripps Institution of Oceanography, UC San Diego",
        homepage="https://scrippsco2.ucsd.edu/data/atmospheric-co2-data/sampling-station-records/mauna-loa-observatory-hawaii/",
        version="Archive of {}",
        version_from=("monthly", r"from archive dated (\d{2}-\w{3}-\d{4})"),
        files={"monthly": "https://keelinglabsites.ucsd.edu/websitedataco2/monthly_in_situ_co2_mlo.csv"},
        parse=p.scripps_co2,
        unit="ppm",
        baseline="None: mole fraction in dry air (Scripps 2012 scale)",
        uncertainty="None in this file",
        licence=CC_BY
        | {
            "found": "\"Scripps CO2 program data and graphics on scrippsco2.ucsd.edu are licensed under a CC BY license, Creative Commons Attribution 4.0 International License\", with credit to the Scripps Institution of Oceanography at UC San Diego.",
            "foundAt": "https://scrippsco2.ucsd.edu/data/atmospheric-co2-data/sampling-station-records/mauna-loa-observatory-hawaii/",
        },
        citation=(
            "Keeling, C. D. et al. (2001). Exchanges of atmospheric CO2 and 13CO2 with the terrestrial biosphere and oceans from 1978 to 2000. I. Global aspects, "
            "SIO Reference Series, No. 01-06, Scripps Institution of Oceanography, San Diego. Scripps CO2 Program, retrieved {retrieved}."
        ),
        transformation="Annual mean of the twelve monthly values in the publisher's gap-filled column, for years that have all twelve.",
        limits={"first": 1959, "minimum": 300, "maximum": 600},
        note="One site, not a global mean, on a different calibration scale from NOAA's. A gap from December 2022 is filled with measurements from nearby Maunakea.",
    ),
    *[
        Source(
            id=f"{gas.lower()}-igcc",
            indicator=gas.lower(),
            title="IGCC assessment, global",
            publisher="Indicators of Global Climate Change",
            homepage="https://github.com/ClimateIndicator/data",
            version=IGCC_TAG,
            files={"annual": IGCC + "greenhouse_gas_concentrations/ghg_concentrations.csv"},
            parse=p.igcc_concentration(gas),
            unit=unit,
            baseline="None: mole fraction in dry air",
            uncertainty="None in this file",
            licence=IGCC_LICENCE,
            citation=IGCC_CITATION,
            transformation=f"{gas} column copied, rounded to 4 decimals. The file has 1750 and then every year from 1850.",
            limits={"first": 1750, "minimum": low, "maximum": high},
            limits_gaps=tuple(range(1751, 1850)),
            note="Ice cores and firn air before the station networks. For recent years it combines networks, NOAA's among them, so it is not independent of the NOAA line.",
        )
        for gas, unit, low, high in (("CO2", "ppm", 250, 600), ("CH4", "ppb", 600, 3000), ("N2O", "ppb", 250, 450))
    ],
    *[
        Source(
            id=f"{gas.lower()}-noaa-global",
            indicator=gas.lower(),
            title="NOAA global mean",
            publisher="NOAA Global Monitoring Laboratory",
            homepage=f"https://gml.noaa.gov/ccgg/trends_{gas.lower()}/",
            version="File of {}",
            version_from=("annual", r"# File Creation: (.+)"),
            files={"annual": GML + f"{gas.lower()}/{gas.lower()}_annmean_gl.csv"},
            parse=p.noaa_gml,
            unit="ppb",
            baseline="None: mole fraction in dry air",
            uncertainty="One standard deviation, as published",
            licence=US_GOV | {"found": NOAA_SERVERS + " The file itself says the data are \"made freely available to the public and the scientific community\".", "foundAt": "https://gml.noaa.gov/about/disclaimer.html"},
            citation=f"Thoning, K., Dlugokencky, E., Lan, X. and NOAA Global Monitoring Laboratory (2022). Trends in globally-averaged CH4, N2O, and SF6 ({gas} annual means). NOAA GML. https://doi.org/10.15138/P8XG-AA10. Accessed {{retrieved}}.",
            transformation="Annual means copied; the range is the mean plus and minus the published uncertainty.",
            limits={"first": first, "minimum": low, "maximum": high},
        )
        for gas, first, low, high in (("CH4", 1984, 1500, 3000), ("N2O", 2001, 300, 450))
    ],
    Source(
        id="sea-level-tide-gauges",
        indicator="sea-level",
        title="Tide-gauge ensemble (AR6)",
        publisher="IPCC AR6 ensemble, distributed by Indicators of Global Climate Change",
        homepage="https://github.com/ClimateIndicator/data",
        version=IGCC_TAG,
        files={"annual": IGCC + "sea_level_rise/AR6_GMSL_TG_ensemble_FGD.csv"},
        parse=p.igcc_plus_minus("central_estimate", "total_uncertainty"),
        unit="mm",
        baseline="1995–2014 mean, as rebased by the publisher (the series ends before 2014)",
        uncertainty="The central estimate plus and minus the published total uncertainty; the file does not state its level",
        licence=IGCC_LICENCE,
        citation=IGCC_CITATION + ". The ensemble of reconstructions is described in Palmer, M. D. et al. (2021), https://doi.org/10.1088/1748-9326/abdaec",
        transformation="Central estimate copied, rounded to 4 decimals.",
        limits={"first": 1900, "minimum": -400, "maximum": 400},
        note="An average of several published reconstructions, frozen as assessed in AR6.",
        max_lag=None,
    ),
    Source(
        id="sea-level-altimetry-igcc",
        indicator="sea-level",
        title="Satellite altimetry ensemble (IGCC)",
        publisher="Indicators of Global Climate Change",
        homepage="https://github.com/ClimateIndicator/data",
        version=IGCC_TAG,
        files={"annual": IGCC + "sea_level_rise/altimetry_ens.csv"},
        parse=p.igcc_plus_minus("mean", "std"),
        unit="mm",
        baseline="1995–2014 mean",
        uncertainty="One standard deviation across the altimetry products averaged",
        licence=IGCC_LICENCE,
        citation=IGCC_CITATION,
        transformation="Mean copied, rounded to 4 decimals.",
        limits={"first": 1993, "minimum": -400, "maximum": 400},
    ),
    Source(
        id="sea-level-altimetry-noaa",
        indicator="sea-level",
        title="NOAA satellite altimetry",
        publisher="NOAA Laboratory for Satellite Altimetry",
        homepage="https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/LSA_SLR_timeseries_global.php",
        version="No release number; taken as retrieved",
        files={"series": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_gbl_free_all_66.csv"},
        parse=p.noaa_altimetry,
        unit="mm",
        baseline="The publisher's mean sea surface",
        uncertainty="None in this file",
        # This laboratory's page gives its own terms and does not say "public domain".
        licence={
            "spdx": "LicenseRef-NOAA-STAR",
            "name": "NOAA STAR terms: free use with credit",
            "url": "https://www.star.nesdis.noaa.gov/star/productdisclaimer.php",
            "found": "\"Users are free to use the images or information hosted on this site as they wish, as long as credit is given to the NOAA / NESDIS Center for Satellite Applications and Research.\"",
            "foundAt": "https://www.star.nesdis.noaa.gov/star/productdisclaimer.php",
        },
        citation="Altimetry data are provided by NOAA Laboratory for Satellite Altimetry. NOAA / NESDIS Center for Satellite Applications and Research, retrieved {retrieved}.",
        transformation="Seasonal signal already removed by the publisher. Mean of all missions in each calendar month, then the mean of twelve months, for years that have all twelve.",
        limits={"first": 1993, "minimum": -400, "maximum": 400},
        max_lag=3,
        note="66°S to 66°N, and without the correction for glacial isostatic adjustment, which the publisher puts at +0.2 to +0.5 mm a year. An experimental product, not an operational one.",
    ),
    Source(
        id="ocean-heat-jma",
        indicator="ocean-heat",
        title="JMA",
        publisher="Japan Meteorological Agency",
        homepage="https://www.data.jma.go.jp/kaiyou/english/ohc/ohc_global_en.html",
        version="Updated on {}",
        version_from=("annual", r"# Updated on (.+)"),
        files={"annual": "https://www.data.jma.go.jp/kaiyou/data/english/ohc/ohc_global_1955.txt"},
        parse=p.jma_ocean_heat,
        unit="ZJ",
        baseline="1955",
        uncertainty="95% confidence interval of the analysis, as published",
        licence={
            "spdx": "LicenseRef-Japan-PDL-1.0",
            "name": "Public Data License (Version 1.0), Japan",
            "url": "https://www.digital.go.jp/resources/open_data/public_data_license_v1.0",
            "found": "Website content \"may be used in accordance with the terms and conditions of use stipulated in Public Data License (Version 1.0)\"; the source must be cited and edits stated. The notice says the terms are compatible with CC BY 4.0.",
            "foundAt": "https://www.jma.go.jp/jma/en/copyright.html",
        },
        citation=(
            "Based on \"Global ocean heat content\" (Japan Meteorological Agency), https://www.data.jma.go.jp/kaiyou/english/ohc/ohc_global_en.html, retrieved {retrieved}, edited. "
            "Updated from Ishii, M. et al. (2017), Accuracy of global upper ocean heat content estimation expected from present observational data sets, SOLA, 13, 163–167, https://doi.org/10.2151/sola.2017-030"
        ),
        transformation="0–2000 m column converted from 10²² J to ZJ (×10).",
        limits={"first": 1955, "minimum": -500, "maximum": 1500},
    ),
    Source(
        id="ocean-heat-igcc",
        indicator="ocean-heat",
        title="IGCC assessment",
        publisher="Indicators of Global Climate Change",
        homepage="https://github.com/ClimateIndicator/data",
        version=IGCC_TAG,
        files={"annual": IGCC + "earth_energy_imbalance/earth_energy_imbalance.csv"},
        parse=p.igcc_ocean_heat,
        unit="ZJ",
        baseline="1971",
        uncertainty="Not given: the two layers have separate errors, and how they are correlated is not published",
        licence=IGCC_LICENCE,
        citation=IGCC_CITATION,
        transformation="Sum of the 0–700 m and 700–2000 m columns. The file's last row has values but no year, so it is left out.",
        limits={"first": 1971, "minimum": -500, "maximum": 1500},
        max_lag=3,
        note="An average of several ocean analyses. Some of its inputs may also be used in other estimates.",
    ),
    *[
        Source(
            id=f"{pole}-sea-ice-osisaf",
            indicator=f"{pole}-sea-ice",
            title="OSI SAF Sea Ice Index",
            publisher="EUMETSAT OSI SAF, Norwegian Meteorological Institute",
            homepage="https://osi-saf.eumetsat.int/products/osi-420-a",
            version="3.0 (OSI-420-a), file of {}",
            version_from=("monthly", r"# Creation date: (\d{4}-\d{2}-\d{2})"),
            files={"monthly": f"https://osisaf-hl.met.no/archive/osisaf/sea-ice-index/v3p0/timeseries/{h}/ice_extent_{h}_sii-v3p0_monthly.txt"},
            parse=p.osisaf_extent(month),
            unit="million km²",
            baseline=f"None: mean extent in {name}",
            uncertainty="None in this file",
            licence=CC_BY | {"found": "The product page: \"Licensed under CC BY 4.0 by EUMETSAT\"; \"You must include attribution to EUMETSAT OSI SAF\".", "foundAt": "https://osi-saf.eumetsat.int/products/osi-420-a"},
            # The product page's recommended citation: the year belongs to the product and its DOI, not to the download.
            citation="EUMETSAT OSI SAF, Sea-Ice Index (2026), OSI-420-a, https://doi.org/10.15770/EUM_SAF_OSI_0026. Retrieved {retrieved}.",
            transformation=f"{name} monthly means taken from the monthly file and converted from km² to million km².",
            limits={"first": 1979, "minimum": 0.5, "maximum": 12},
        )
        for pole, h, month, name in (("arctic", "nh", 9, "September"), ("antarctic", "sh", 2, "February"))
    ],
    Source(
        id="glaciers-wgms",
        indicator="glaciers",
        title="WGMS reference glaciers",
        publisher="World Glacier Monitoring Service",
        homepage="https://wgms.ch/global-glacier-state/",
        version="FoG database of {}",
        version_from=("annual", r"\?db=(\d{4}-\d{2}-\d{2})"),
        files={"annual": Page("https://wgms.ch/global-glacier-state/", r"https://wgms\.ch/data/faq/mb_ref\.csv\?db=\d{4}-\d{2}-\d{2}")},
        cited=Cited("https://wgms.ch/data_databaseversions/", r"WGMS \((\d{{4}})\): Fluctuations of Glaciers \(FoG\) Database\.[^\n]*?https://doi\.org/10\.5904/wgms-fog-{release}(?![\d-])"),
        parse=p.wgms_cumulative,
        unit="m water equivalent",
        baseline="1970",
        uncertainty="None in this file",
        licence=CC_BY
        | {
            "found": "\"WGMS data are open access under the requirement of correct citation (see database version), which corresponds to a CC BY 4.0 license by Creative Commons.\"",
            "foundAt": "https://wgms.ch/data_policy/",
        },
        citation=(
            "WGMS ({year}). Fluctuations of Glaciers (FoG) Database. World Glacier Monitoring Service, Zurich, Switzerland. https://doi.org/10.5904/wgms-fog-{release}. "
            "Series as retrieved {retrieved}."
        ),
        transformation="Cumulative mean of the regional averages converted from mm to m water equivalent.",
        limits={"first": 1950, "minimum": -100, "maximum": 30},
        note="About 60 well-observed glaciers, averaged by mountain region: an index, not the mass of all glaciers. A year is the glaciers' balance year that ends in it: 1950 is 1949/50. The publisher advises caution before 1960 and for the last years.",
    ),
]

# An assessment, kept apart from the observations: it has its own columns.
HUMAN_INDUCED = Source(
    id="human-induced-warming-igcc",
    indicator="human-induced-warming",
    title="Human-induced warming (IGCC assessment)",
    publisher="Indicators of Global Climate Change",
    homepage="https://github.com/ClimateIndicator/data",
    version=IGCC_TAG,
    files={"headlines": IGCC + "anthropogenic_warming/Assessment-Update-2025_GMST_headlines.csv"},
    parse=p.igcc_human_induced,
    unit="°C",
    baseline="1850–1900 mean",
    # The columns are named p05 and p95, but hold what the paper (section 8.1, Table 6) calls the likely range.
    uncertainty="Likely range, as assessed: the smallest range, to 0.1 °C, that holds the 5% to 95% range of each of three attribution methods",
    licence=IGCC_LICENCE,
    citation=IGCC_CITATION,
    transformation="The anthropogenic columns of two rows: the newest ten-year mean and the newest single year by the SR1.5 definition.",
    limits={},
)

EXCLUDED = [
    {"name": "NSIDC Sea Ice Index (G02135, version 4)", "reason": "The dataset page requires citation but states no licence, and NSIDC is a university centre, not a federal agency. Terms unclear. Sea ice therefore has one dataset.", "url": "https://nsidc.org/data/g02135/versions/4"},
    {"name": "Frederikse et al. 2020 sea-level reconstruction", "reason": "The Zenodo record gives a closed licence (\"All Rights Reserved\").", "url": "https://zenodo.org/records/3862995"},
    {"name": "Church and White 2011 sea-level reconstruction (CSIRO)", "reason": "The download page asks for acknowledgement but states no licence. Terms unclear.", "url": "https://www.cmar.csiro.au/sealevel/sl_data_cmar.html"},
    {"name": "Jevrejeva et al. 2014 sea-level reconstruction (PSMSL)", "reason": "The page states no licence. Terms unclear.", "url": "https://psmsl.org/products/reconstructions/jevrejevaetal2014.php"},
    {
        "name": "AVISO global mean sea level",
        "reason": "Checked 2027-01-01. AVISO licence issue 20, sections 3.1 and 3.2, requires attribution, citation, a licence link and notice of changes. Onward mass distribution of original unmodified data through an operational platform requires written CNES authorisation. This restriction does not apply to adapted products. Only the IGCC ensemble is used here.",
        "url": "https://www.aviso.altimetry.fr/fileadmin/documents/data/License_Aviso_ini.pdf",
    },
    {
        "name": "NASA global mean sea level",
        "reason": "On 2027-01-01 the PO.DAAC product page returned HTTP 503 and https://sealevel.nasa.gov/understanding-sea-level/key-indicators/global-mean-sea-level returned HTTP 404. Terms unverified. Only the IGCC ensemble is used here.",
        "url": "https://podaac.jpl.nasa.gov/dataset/MERGED_TP_J1_OSTM_OST_GMSL_ASCII_V52",
    },
    {
        "name": "University of Colorado global mean sea level",
        "reason": "Checked 2027-01-01. The Sea Level Research Group home page and 2026 release 3 page offer downloads and carry a university copyright notice. Neither states a redistribution licence. Only the IGCC ensemble is used here.",
        "url": "https://sealevel.colorado.edu/data/2026rel3",
    },
    {
        "name": "Ice-sheet mass balance (IMBIE)",
        "reason": "Checked 2027-01-01. The 2026 Greenland and Antarctica dataset linked from https://imbie.org/science/ is available under the Open Government Licence v3.0 according to the UK Polar Data Centre. The pack does not include an ice-sheet indicator.",
        "url": "https://data.bas.ac.uk/full-record.php?id=GB/NERC/BAS/PDC/02074",
    },
    {"name": "Ocean heat content of NOAA NCEI", "reason": "Not yet included. A US Government work whose metadata asks for citation but states no licence. Whether to include it has not been decided.", "url": "https://www.ncei.noaa.gov/access/global-ocean-heat-content/"},
]
