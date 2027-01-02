"""Offline tests of the monthly ERA5 baseline with synthetic NetCDF and daily CSV."""

from datetime import date, timedelta
import hashlib
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import xarray as xr

import heat_baseline as heat


def iapws(t):
    """Saturation pressure of ordinary water in Pa, IAPWS SR1-86(1992), eq. 1."""
    u = 1 - t / 647.096
    return 22.064e6 * math.exp(647.096 / t * (
        -7.85951783 * u + 1.84408259 * u**1.5 - 11.7866497 * u**3
        + 22.6807411 * u**3.5 - 15.9618719 * u**4 + 1.80122502 * u**7.5
    ))


def dataset(year, temperature, dewpoint):
    coords = {
        "valid_time": np.arange(f"{year}-01", f"{year + 1}-01", dtype="datetime64[M]").astype("datetime64[s]"),
        "latitude": [90, 0, -90],
        "longitude": [0, 90, 180, 270],
    }
    fields = {}
    for name, value, param in (("t2m", temperature, 167), ("d2m", dewpoint, 168)):
        data = np.broadcast_to(value, (12, 3, 4)).copy() + 273.15
        fields[name] = (tuple(coords), data, {"units": "K", "GRIB_paramId": param})
    return xr.Dataset(fields, coords=coords, attrs={"GRIB_centre": "ecmf"})


def daily_csv(path, value_of):
    day = date(1995, 1, 1)
    digest = hashlib.sha256()
    with path.open("w") as stream:
        stream.write("# Units: deg. C\ndate,2t,clim_91-20,ano_91-20,status\n")
        while day.year <= 2014:
            pair = f"{day},{value_of(day):.3f}"
            stream.write(pair + ",12.0,-0.5,FINAL\n")
            digest.update((pair + "\n").encode())
            day += timedelta(days=1)
    return digest.hexdigest()


class Baseline(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.daily = self.root / "daily.csv"

    def test_relative_humidity_matches_independent_water_pressure(self):
        t = np.array([283.15, 293.15, 313.15, 331.0])
        td = np.array([273.16, 283.15, 291.15, 309.0])
        reference = [100 * iapws(d) / iapws(v) for d, v in zip(td, t, strict=True)]
        np.testing.assert_allclose(heat._relative_humidity(t, td), reference, rtol=0, atol=0.05)
        np.testing.assert_array_equal(heat._relative_humidity(t, t), 100)

    def test_cold_cells_use_supercooled_water_and_overshoots_are_limited(self):
        # Liquid water saturation pressure at -30 °C is about 51 Pa, distinct
        # from the 38 Pa over ice (Murphy & Koop 2005, equations 10 and 7).
        self.assertAlmostEqual(math.exp(heat._log_pressure(np.array([243.15]))[0]), 51, delta=0.1)
        temperature = np.array([300.0])
        np.testing.assert_array_equal(heat._relative_humidity(temperature, temperature + 0.005), 100)
        for value in [300.02, 122, np.nan, np.inf]:
            with self.assertRaises(ValueError):
                heat._relative_humidity(temperature, np.array([value]))

    def test_twenty_annual_files_through_the_packed_baseline(self):
        paths = []
        for year in heat.YEARS:
            path = self.root / f"{year}.nc"
            dataset(year, 15.004, 15.004).to_netcdf(path, engine="h5netcdf")
            paths.append(path)
        pin = daily_csv(self.daily, lambda day: 15.004)
        with patch.object(heat, "PULSE_PIN", pin), patch.object(heat, "SPACING", 90):
            result = heat.reduce_baseline(paths, self.daily)
            check = result["check"]
            self.assertEqual(check["day_counts"][1], 565)
            self.assertEqual(sum(check["day_counts"]), 7305)
            self.assertAlmostEqual(check["raw_max_abs_error_degC"], 0, delta=1e-12)
            self.assertAlmostEqual(check["max_abs_error_degC"], 0.004)
            np.testing.assert_array_equal(result["tas"], 15)
            np.testing.assert_array_equal(result["hurs"], 100)
            source = heat.pulse_source(self.daily, "2028-02-02")
            self.assertIn("2028-02-02", source["attribution"])
            self.assertEqual(source["subset_sha256"], pin)
        wrong = daily_csv(self.daily, lambda day: 14.952)
        # The packed field alone would pass (difference 0.048 °C). Its raw
        # mean misses by 0.052 °C and must fail the separate comparison.
        with patch.object(heat, "PULSE_PIN", wrong), patch.object(heat, "SPACING", 90):
            with self.assertRaisesRegex(ValueError, "area-weighted"):
                heat.reduce_baseline(paths, self.daily)

    def test_global_means_daily_weighting_and_humidity_before_averaging(self):
        # Two distinct pairs, with February 1996 one day longer.
        files = []
        for year, t, td in ((1995, 10, 10), (1996, 30, 10)):
            path = self.root / f"{year}.nc"
            dataset(year, t, td).to_netcdf(path, engine="h5netcdf")
            files.append(path)
        tas, hurs, check = heat._climatology(files, range(1995, 1997), 90)
        self.assertEqual(tas.shape, (12, 180, 288))
        self.assertEqual(check["day_counts"][1], 57)
        self.assertEqual(check["native_month_cells_capped_at_saturation"], 0)
        self.assertAlmostEqual(tas[0, 0, 0], 20)
        self.assertAlmostEqual(tas[1, 0, 0], (28 * 10 + 29 * 30) / 57)
        expected = (28 * 100 + 29 * 100 * iapws(283.15) / iapws(303.15)) / 57
        self.assertAlmostEqual(hurs[1, 0, 0], expected, delta=0.05)
        self.assertGreater(abs(hurs[1, 0, 0] - 100 * iapws(283.15) / iapws(293.15)), 5)

    def test_axis_orientation_polar_areas_and_longitude_wrap(self):
        path = self.root / "grid.nc"
        t = np.array([[40, 20, 20, 20], [30, 10, 10, 10], [25, 5, 5, 5]])
        dataset(1995, t, t + 0.005).to_netcdf(path, engine="h5netcdf")
        tas, hurs, check = heat._climatology([path], range(1995, 1996), 90)
        np.testing.assert_allclose(tas[:, 0, 0], 25, atol=1e-12, rtol=0)
        np.testing.assert_allclose(tas[:, -1, -1], 40, atol=1e-12, rtol=0)
        np.testing.assert_allclose(tas[:, 90, 72], 10, atol=1e-12, rtol=0)
        self.assertEqual(check["native_month_cells_capped_at_saturation"], 12 * 3 * 4)
        np.testing.assert_allclose(hurs, 100, rtol=0, atol=1e-12)
        equator = math.sin(math.radians(45))
        expected = 15 * equator + (25 + 10) * (1 - equator) / 2
        self.assertAlmostEqual(heat.existing.global_mean(tas[0]), expected)

    def test_disagreed_dates_fields_and_era5_stream_fail(self):
        ds = dataset(1995, 20, 15)
        lat, lon = np.arange(-90, 91, 90), np.arange(0, 360, 90)
        for invalid in [
            ds.isel(valid_time=slice(11)), ds.isel(valid_time=slice(None, None, -1)),
            ds.assign_coords(longitude=lon + 1), ds.assign_coords(latitude=lat),
            ds.assign(expver="0005"), ds.assign_attrs(GRIB_centre="other"),
            ds.drop_vars("d2m"), ds.assign(d2m=ds.d2m.assign_attrs(units="degC")),
            ds.assign(t2m=ds.t2m.assign_attrs(GRIB_paramId=168)),
        ]:
            with self.assertRaises(ValueError):
                heat._check_file(invalid, 1995, lat, lon)
        with self.assertRaises(ValueError):
            heat._check_file(ds, 1996, lat, lon)
        with self.assertRaisesRegex(ValueError, "one monthly file per year"):
            heat._climatology([], heat.YEARS, heat.SPACING)

    def test_reference_requires_every_date_and_pinned_final_absolute_values(self):
        pin = daily_csv(self.daily, lambda d: 20 if d.month == 2 and d.day == 29 else 10)
        original = self.daily.read_bytes()
        with patch.object(heat, "PULSE_PIN", pin):
            monthly = heat._pulse(original)
            self.assertAlmostEqual(monthly[1], (560 * 10 + 5 * 20) / 565)
            self.assertEqual(heat.pulse_source(self.daily)["sha256"], hashlib.sha256(original).hexdigest())
            for old, new in [
                (b"FINAL", b"PRELIMINARY"), (b"10.000", b"10.001"), (b"1996-02-29", b"1996-02-28"),
                (b"2t,", b"2d,"), (b"deg. C", b"K"), (b"10.000", b"NaN"),
            ]:
                with self.subTest(old=old), self.assertRaises(ValueError):
                    heat._pulse(original.replace(old, new, 1))
            with self.assertRaisesRegex(ValueError, "incomplete"):
                heat._pulse(original.rsplit(b"\n", 2)[0])
            np.testing.assert_array_equal(heat._pulse(original + b"2015-01-01,99,0,99,PRELIMINARY\n"), monthly)

    def test_raw_and_decoded_temperature_limits_and_humidity_bounds(self):
        pin = daily_csv(self.daily, lambda d: 15)
        tas = np.full((12, 180, 288), 15.04)
        hurs = np.full_like(tas, 100.0)
        with patch.object(heat, "PULSE_PIN", pin):
            check = heat.verify_baseline(tas, hurs, self.daily)
            self.assertAlmostEqual(check["max_abs_error_degC"], 0.04)
            self.assertEqual(check["tolerance_degC"], 0.05)
            tas[4] += 0.02
            with self.assertRaisesRegex(ValueError, "area-weighted"):
                heat.verify_baseline(tas, hurs, self.daily)
            tas[4] -= 0.02
            for value in [100.01, -0.01, np.nan]:
                hurs[9, -1, -1] = value
                with self.assertRaises(ValueError):
                    heat.verify_baseline(tas, hurs, self.daily)
            with self.assertRaises(ValueError):
                heat.verify_baseline(tas[:-1], hurs, self.daily)


if __name__ == "__main__":
    unittest.main()
