# Data builders and checks

Start with the pack's manifest for its inputs, versions, checksums and
licence terms. Each builder describes the environment it needs. Run commands
from the repository root unless the guide specifies another directory.

- [Monthly temperature and humidity for heat stress](heat-climatology.md)
  covers the owner-run ERA5 acquisition, offline builders and pack checks.
  It uses the ten members selected for the [warming map](../docs/features/warming-map.md).
- [Observations](observations/README.md) covers the mirror and review checks.
- [Knowledge](../knowledge/README.md) explains how to validate the entries and
  regenerate the pack and bundle. [Paper intake](../docs/features/paper-intake.md)
  describes how the shared intake modules run.
- [Source watch](watch/README.md) describes the checks for updates.
  [Automation](../docs/architecture/automation.md) explains which workflows
  can push branches and how their checks start.

Use `node validation/check.mjs` to check the files of the packs that ship
with the site. See [the repository checks](../AGENTS.md) for the other tests.
