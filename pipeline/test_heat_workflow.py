"""Check the manual heat build from the workflow file alone."""

from pathlib import Path
import shlex
import unittest

import yaml


WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/heat-climatology.yml"


class HeatWorkflow(unittest.TestCase):
    def setUp(self):
        self.workflow = yaml.safe_load(WORKFLOW.read_bytes())
        self.job = self.workflow["jobs"]["build"]
        self.steps = self.job["steps"]

    def test_manual_main_only_with_read_access(self):
        # PyYAML reads the unquoted YAML 1.1 key "on" as True.
        self.assertEqual(self.workflow.get("on", self.workflow.get(True)), {"workflow_dispatch": None})
        self.assertEqual(set(self.workflow["jobs"]), {"build"})
        self.assertEqual(self.job["if"], "github.ref == 'refs/heads/main'")
        self.assertEqual(self.workflow["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", self.job)

    def test_pinned_actions_and_checkout(self):
        actions = [step["uses"] for step in self.steps if "uses" in step]
        self.assertEqual([ref.split("@")[0] for ref in actions], [
            "actions/checkout", "actions/setup-node", "actions/setup-python", "actions/upload-artifact"
        ])
        for ref in actions:
            self.assertRegex(ref, r"@[0-9a-f]{40}$")
        self.assertEqual(self.steps[0]["uses"], actions[0])
        self.assertEqual(self.steps[0]["with"]["ref"], "${{ github.sha }}")
        self.assertIs(self.steps[0]["with"]["persist-credentials"], False)

    def test_only_the_era5_client_gets_the_secret(self):
        client, = [step for step in self.steps if "ECMWF_DATASTORES_KEY" in step.get("env", {})]
        self.assertEqual(client["run"].strip(), 'python pipeline/heat_era5.py "$RUNNER_TEMP/inputs/era5"')
        self.assertEqual(client.pop("env"), {"ECMWF_DATASTORES_KEY": "${{ secrets.CDS_API_KEY }}"})
        self.assertNotRegex(str(self.workflow).lower(), r"secrets|cds_api_key|ecmwf_datastores_key")

    def test_checks_gate_the_artifact(self):
        self.assertFalse(self.job.get("continue-on-error"))
        for step in self.steps:
            self.assertNotIn("if", step)
            self.assertFalse(step.get("continue-on-error"))
        self.assertTrue(self.steps[-1]["uses"].startswith("actions/upload-artifact@"))
        commands = [line for step in self.steps[:-2] for line in step.get("run", "").splitlines()]
        checks = [
            "python -m unittest discover -s pipeline -p 'test_*heat*.py'",
            "node --test pipeline/test_heat_knowledge.mjs",
            'python pipeline/build_heat_pack.py public "$RUNNER_TEMP/inputs"',
            'python pipeline/heat_era5.py "$RUNNER_TEMP/inputs/era5"',
            'python pipeline/build_heat_pack.py models "$RUNNER_TEMP/inputs"',
            'python pipeline/build_heat_pack.py build "$RUNNER_TEMP/inputs" "$PACK"',
            'python pipeline/build_heat_pack.py build "$RUNNER_TEMP/inputs" "$RUNNER_TEMP/second"',
            'diff --recursive --brief "$PACK" "$RUNNER_TEMP/second"',
            "node pipeline/heat_knowledge.mjs",
            "node pipeline/knowledge/validate.mjs",
            'node pipeline/knowledge/build.mjs --check --python "$RUNNER_TEMP/relate/bin/python"',
            "node validation/check.mjs",
            "npx --no-install vitest run src/lib/packs/licence.test.ts",
        ]
        self.assertEqual([line for line in commands if line in checks], checks)

    def test_artifact_contains_only_review_files(self):
        self.assertEqual(self.job["env"]["PACK"], "app/static/packs/heat-climatology")
        self.assertEqual(self.steps[-1]["with"]["path"], "${{ runner.temp }}/result")
        self.assertEqual(self.steps[-1]["with"]["if-no-files-found"], "error")
        for step in self.steps[:-2]:
            self.assertNotIn("/result", step.get("run", ""))
        assembly = self.steps[-2]["run"].replace("\\\n", " ")
        self.assertNotIn("/inputs", assembly)
        self.assertEqual([shlex.split(line) for line in assembly.splitlines() if "/result" in line], [
            ["mkdir", "$RUNNER_TEMP/result"],
            ["cp", "-r", "--parents", "$PACK", "knowledge/entries/datasets/heat-climatology.json",
             "knowledge/entries/variables/near-surface-relative-humidity.json",
             "knowledge/entries/sources/era5-monthly-single-levels.json",
             "docs/features/data-licences.md", "$RUNNER_TEMP/result"],
        ])


if __name__ == "__main__":
    unittest.main()
