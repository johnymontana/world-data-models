"""python3 pipeline/test_gases_fetch.py"""

import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import build_gases_pack as gases


class Fetch(unittest.TestCase):
    url = "https://example.org/source"
    name = "sample.csv"

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.cache = Path(work.name)
        source = self.url, hashlib.sha256(b"sample").hexdigest()
        sources = patch.dict(gases.SOURCES, {self.name: source})
        sources.start()
        self.addCleanup(sources.stop)

    @patch("urllib.request.urlopen")
    def test_one_request_even_when_refused(self, open_url):
        for status in (403, 429):
            with self.subTest(status=status):
                open_url.reset_mock()
                open_url.side_effect = HTTPError(self.url, status, "refused", {}, None)
                with self.assertRaises(HTTPError):
                    gases.fetch(self.cache, self.name)
                open_url.assert_called_once()
                self.assertFalse((self.cache / self.name).exists())

    @patch("urllib.request.urlopen")
    def test_checks_the_pin_again_on_reuse(self, open_url):
        open_url.return_value = io.BytesIO(b"sample")
        path = gases.fetch(self.cache, self.name)
        self.assertEqual(path.read_bytes(), b"sample")
        self.assertEqual(gases.fetch(self.cache, self.name), path)
        path.write_bytes(b"changed")
        with self.assertRaisesRegex(SystemExit, "the source has changed"):
            gases.fetch(self.cache, self.name)
        open_url.assert_called_once()


if __name__ == "__main__":
    unittest.main()
