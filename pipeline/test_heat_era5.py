"""Offline tests for the owner-run ERA5 acquisition. No CDS client is started."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import date
import hashlib
import io
import json
import logging
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import requests

import heat_era5 as era5

# The downstream tests exercise real NetCDF parsing. Here only the HDF5
# signature and byte checks cross the boundary to the cache.
SIGNATURE = b"\x89HDF\r\n\x1a\n"


def payload(year):
    return SIGNATURE + str(year).encode()


def write_fixture(result, target):
    target.write_bytes(result)


class Acquisition(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.cache = Path(temporary.name) / "era5"
        self.factory = Mock()
        self.submit = self.factory.return_value.submit_and_wait_on_results
        self.submit.side_effect = lambda _, request: payload(request["year"][0])

    def test_one_global_request_per_year_and_replay_offline(self):
        era5.acquire(self.cache, self.factory, write_fixture)
        options = self.factory.call_args.kwargs
        self.assertEqual(options["maximum_tries"], 1)
        self.assertEqual(options["url"], "https://cds.climate.copernicus.eu/api")
        self.assertFalse(options["session"].trust_env)
        paths, index = era5.verified_inputs(self.cache)
        self.assertEqual(len(paths), 20)
        self.assertEqual(len(self.submit.call_args_list), 20)
        self.assertEqual(set(index), {"dataset", "files", "retrieved"})
        date.fromisoformat(index["retrieved"])
        for year, path, record, call in zip(range(1995, 2015), paths, index["files"], self.submit.call_args_list, strict=True):
            self.assertEqual(path, self.cache / f"{year}.nc")
            self.assertEqual(record["sha256"], hashlib.sha256(payload(year)).hexdigest())
            self.assertEqual(record["bytes"], len(payload(year)))
            self.assertEqual(call.args, ("reanalysis-era5-single-levels-monthly-means", record["request"]))
            self.assertEqual(record["request"], {
                "product_type": ["monthly_averaged_reanalysis"],
                "variable": ["2m_temperature", "2m_dewpoint_temperature"],
                "year": [str(year)], "month": [f"{m:02d}" for m in range(1, 13)],
                "time": ["00:00"], "data_format": "netcdf", "download_format": "unarchived",
            })
        with self.assertRaisesRegex(ValueError, "empty"):
            era5.acquire(self.cache, self.factory, write_fixture)
        self.factory.assert_called_once()

    def test_byte_or_request_change_stops_replay(self):
        era5.acquire(self.cache, self.factory, write_fixture)
        path = self.cache / "era5.json"
        original = path.read_bytes()
        index = json.loads(original)
        index["files"][0]["request"]["year"] = ["1994"]
        path.write_text(json.dumps(index))
        with self.assertRaisesRegex(ValueError, "differs"):
            era5.verified_inputs(self.cache)
        path.write_bytes(original)
        (self.cache / "1995.nc").write_bytes(payload(1996))
        with self.assertRaisesRegex(ValueError, "differs"):
            era5.verified_inputs(self.cache)

    def test_no_retry_or_final_index_on_refusal(self):
        self.submit.side_effect = [payload(1995), RuntimeError("refusal")]
        with self.assertRaisesRegex(RuntimeError, "refusal"):
            era5.acquire(self.cache, self.factory, write_fixture)
        self.assertEqual(self.submit.call_count, 2)
        self.assertEqual(list(self.cache.iterdir()), [self.cache / "1995.nc"])

    def test_reject_archived_data_before_asking_for_the_next_year(self):
        self.submit.side_effect = [b"PK\x03\x04other"]
        with self.assertRaisesRegex(ValueError, "NetCDF4"):
            era5.acquire(self.cache, self.factory, write_fixture)
        self.submit.assert_called_once()
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_cli_error_hides_remote_diagnostics(self):
        def refuse(**kwargs):
            print("remote diagnostic")
            logging.error("remote diagnostic")
            raise RuntimeError("remote diagnostic")

        messages = io.StringIO()
        with patch("ecmwf.datastores.Client", refuse), redirect_stderr(messages), redirect_stdout(messages):
            self.assertEqual(era5.main([str(self.cache)]), 1)
        self.assertNotIn("remote diagnostic", messages.getvalue())
        self.assertIn("ERA5 acquisition stopped", messages.getvalue())


class Requests(unittest.TestCase):
    def test_client_only_contacts_cds_and_refuses_redirects(self):
        with patch.object(requests.Session, "send") as send, era5.Direct() as session:
            for url in ("http://cds.climate.copernicus.eu/api", "https://example.org/file",
                        "https://cds.climate.copernicus.eu:444/api", "https://files.ecmwf.int/"):
                with self.subTest(url=url), self.assertRaises(ValueError):
                    session.get(url)
            send.assert_not_called()
            send.return_value.status_code = 302
            with self.assertRaisesRegex(ValueError, "CDS request failed"):
                session.get(era5.API)
            send.assert_called_once()
            self.assertFalse(send.call_args.kwargs["allow_redirects"])

    def test_anonymous_transfer_is_one_get_with_exact_length(self):
        result = SimpleNamespace(location="https://files.ecmwf.int/file", content_length=10)
        with tempfile.TemporaryDirectory() as tmp, patch.object(requests.Session, "send") as send:
            for code, data in ((429, b""), (200, b"short"), (200, b"more than ten"), (200, b"0123456789")):
                with self.subTest(status=code, data=data):
                    target = Path(tmp) / f"{code}-{len(data)}"
                    send.reset_mock()
                    response = send.return_value
                    response.status_code = code
                    response.__enter__.return_value = response
                    response.iter_content.return_value = [data]
                    if len(data) != result.content_length:
                        with self.assertRaises(ValueError):
                            era5.download_file(result, target)
                    else:
                        era5.download_file(result, target)
                        self.assertEqual(target.read_bytes(), data)
                    send.assert_called_once()
                    self.assertEqual(send.call_args.args[0].method, "GET")
                    self.assertFalse(send.call_args.kwargs["allow_redirects"])


if __name__ == "__main__":
    unittest.main()
