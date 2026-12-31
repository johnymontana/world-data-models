#!/usr/bin/env python3
"""Build a browser-openable Relate bundle (.rl) from a format-1 pack.

    python pipeline/build_bundle.py app/static/packs/knowledge app/static/bundles/knowledge.rl

Needs the `relate-db` wheel, pinned to the engine version the app ships:

    uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0

The browser build of the engine reads a JSON (or Markdown) checkpoint and has
no Parquet codec, while a native store writes Parquet by default. So this
builds the store natively, then republishes it with a JSON checkpoint, and
checks that the result opens read-only from bytes, the way the app opens it
with `RelateDb.openBundle`.

Statements mirror app/src/lib/runtime/pack.ts so both routes produce the same
graph. A small JSON report (size, sha256, counts) is written next to the
bundle for the app to verify the download against.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from pathlib import Path

import relate

BATCH = 5_000


def ident(name: str) -> str:
    return "`" + name.replace("`", "``") + "`"


def load_statement(part: dict) -> str:
    if part["kind"] == "node":
        key = ident(part["key"])
        return f"UNWIND $rows AS row MERGE (n:{ident(part['label'])} {{{key}: row.{key}}}) SET n = row"
    return (
        f"UNWIND $rows AS row MATCH (a:{ident(part['from'])} {{key: row.a}}) "
        f"MATCH (b:{ident(part['to'])} {{key: row.b}}) "
        f"CREATE (a)-[r:{ident(part['type'])}]->(b) SET r = row.p"
    )


def read_part(pack: Path, part: dict) -> list[dict]:
    data = (pack / part["file"]).read_bytes()
    if hashlib.sha256(data).hexdigest() != part["sha256"]:
        raise SystemExit(f"{part['file']}: does not match the checksum in the manifest")
    rows = [json.loads(line) for line in data.decode("utf-8").splitlines() if line]
    if len(rows) != part["count"]:
        raise SystemExit(f"{part['file']}: {len(rows)} rows, manifest says {part['count']}")
    return rows


def build(pack: Path, out: Path) -> dict:
    manifest = json.loads((pack / "manifest.json").read_text("utf-8"))
    if manifest.get("format") != 1:
        raise SystemExit(f"{pack}: not a format-1 pack")
    parts = sorted(manifest["parts"], key=lambda p: p["kind"] != "node")  # nodes first

    with tempfile.TemporaryDirectory() as tmp:
        native = Path(tmp) / "native.rl"
        db = relate.Database(str(native), create="must_not_exist")
        for part in parts:
            if part["kind"] == "node":
                db.execute(
                    f"CREATE CONSTRAINT IF NOT EXISTS FOR (n:{ident(part['label'])}) "
                    f"REQUIRE n.{ident(part['key'])} IS UNIQUE"
                )
            rows = read_part(pack, part)
            statement = load_statement(part)
            for i in range(0, len(rows), BATCH):
                db.execute(statement, {"rows": rows[i : i + BATCH]})
        nodes, relationships = db.node_count(), db.relationship_count()
        db.close()  # checkpoints

        # Republish with the checkpoint codec the browser build can read.
        out.parent.mkdir(parents=True, exist_ok=True)
        out.unlink(missing_ok=True)
        relate.Database.clone_from_bytes(native.read_bytes(), str(out), to_snapshot_format="json")
        out.chmod(0o644)  # the engine writes it owner-only; it is a public asset

    data = out.read_bytes()
    view = relate.Database.open_bytes(data)
    try:
        if (view.node_count(), view.relationship_count()) != (nodes, relationships):
            raise SystemExit("the bundle does not hold the graph that was loaded")
    finally:
        view.close()
    if (nodes, relationships) != (manifest["nodes"], manifest["relationships"]):
        raise SystemExit(f"loaded {nodes} nodes and {relationships} relationships; the manifest states otherwise")

    report = {
        "bundle": out.name,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "nodes": nodes,
        "relationships": relationships,
        "snapshot_format": "json",
        "engine": getattr(relate, "__version__", None),
        "pack": {key: manifest[key] for key in ("name", "sha256", "built", "licence", "sources", "placeholder")},
    }
    out.with_suffix(".json").write_text(json.dumps(report, indent="\t", ensure_ascii=False) + "\n", "utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("pack", type=Path, help="pack directory holding manifest.json")
    parser.add_argument("out", type=Path, help="bundle to write, ending in .rl")
    args = parser.parse_args()
    if args.out.suffix != ".rl":
        parser.error("the output must end in .rl")
    report = build(args.pack, args.out)
    print(json.dumps({k: report[k] for k in ("bundle", "bytes", "sha256", "nodes", "relationships", "engine")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
