"""Exercise the refresh handoff offline, with a local origin and a stub for gh."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from textwrap import dedent

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/observations.yml"
BRANCH = "automation/observations-refresh"


def step(name):
    block = WORKFLOW.read_text().split(f"\n        id: {name}\n", 1)[1].split("\n      - ", 1)[0]
    return dedent(block.split("        run: |\n", 1)[1])


class Refresh(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "output"
        self.previous = self.root / "previous"
        self.env = dict(PATH=os.environ["PATH"], HOME=tmp.name, GIT_CONFIG_NOSYSTEM="1",
                        GIT_ALLOW_PROTOCOL="file", RUNNER_TEMP=tmp.name, GITHUB_OUTPUT=str(self.output),
                        BRANCH=BRANCH)

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

        git("init", "-q", "-b", BRANCH, "source")
        pack = self.root / "source/packs/observations"
        (pack / "data").mkdir(parents=True)
        (pack / "manifest.json").write_text("{}")
        (pack / "data/test.csv").write_text("year,value\n2025,1\n")
        (self.root / "source/other").write_text("outside the pack")
        git("-C", "source", "add", ".")
        git("-C", "source", "-c", "user.name=fixture", "-c", "user.email=", "commit", "-qm", "refresh")
        self.head = git("-C", "source", "rev-parse", "HEAD")
        git("init", "-q", "-b", "main", "runner")
        git("-C", "runner", "remote", "add", "origin", str(self.root / "source"))

    def prior(self, proposal):
        stub = 'gh() { [[ "$*" == "pr list --head $BRANCH --base main --state open "* ]] || return 1; echo "$PROPOSAL"; }\n'
        return subprocess.run(["bash", "-ec", stub + step("prior")], cwd=self.root / "runner",
                              env=dict(self.env, PROPOSAL=proposal), capture_output=True, text=True)

    def mirror_args(self):
        outputs = dict(line.split("=", 1) for line in self.output.read_text().splitlines())
        self.assertEqual(outputs["lease"], self.head)
        self.assertIn("OPEN_PR: ${{ steps.prior.outputs.open }}", WORKFLOW.read_text())
        stub = """python3() { printf '%s\\n' "$@"; }\n"""
        args = subprocess.check_output(["bash", "-ec", stub + step("mirror")], cwd=self.root / "runner",
                                       env=dict(self.env, OPEN_PR=outputs["open"]), text=True).splitlines()
        self.assertEqual(args[0], "pipeline/observations/mirror.py")
        return args

    def test_open_proposal_supplies_only_its_pack(self):
        result = self.prior(f"17\t{self.head}")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("open=17\n", self.output.read_text())
        self.assertEqual(self.mirror_args()[-2:], ["--previous-pack", str(self.previous)])
        self.assertEqual({p.name for p in self.previous.iterdir()}, {"manifest.json", "data"})
        self.assertEqual((self.previous / "data/test.csv").read_text(), "year,value\n2025,1\n")

    def test_branch_without_open_proposal_is_ignored(self):
        result = self.prior("")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("--previous-pack", self.mirror_args())
        self.assertFalse(self.previous.exists())

    def test_moved_head_stops_the_refresh(self):
        self.assertNotEqual(self.prior("17\t" + "a" * 40).returncode, 0)
        self.assertFalse(self.previous.exists())
        self.assertFalse(self.output.exists())

    def test_closed_proposal_stops_before_staging(self):
        stub = 'gh() { [[ "$*" == "pr list --head $BRANCH --base main --state open "* ]]; }\ngit() { exit 99; }\n'
        result = subprocess.run(["bash", "-ec", stub + step("propose")], cwd=self.root / "runner",
                                env=dict(self.env, open="17", lease=self.head), capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("proposal changed", result.stdout)
