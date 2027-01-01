#!/usr/bin/env bash
# Build the `atlas` reference store natively with spatially-relate and
# republish it as a browser-openable bundle (.rl with a JSON checkpoint).
#
#     RELATE_BIN=/path/to/relate SPATIAL_CONFIG_HOME=/path/to/config SPATIAL_REPO=/path/to/spatially-relate \
#       pipeline/build_atlas.sh [app/static/bundles/atlas-native.rl]
#
# What it does
#   1. geo-import   the IPCC AR6 WGI reference regions (58 polygons, GeoJSON)
#                   as :Region nodes in the geometry-as-properties convention
#                   (key, loc, geom as WKT, geomType, bbox, areaM2, perimeterM).
#   2. geo-enrich   a `touches` self-join: (:Region)-[:TOUCHES {sharedBoundaryM}]-(:Region).
#                   All 58 take part, the three that circle the globe too,
#                   which needs spatially-relate f7724ad or later. Some of the
#                   published outlines overlap their neighbour by a sliver, and
#                   `touches` is false for shapes that overlap. An `overlaps`
#                   join adds those pairs, with overlapAreaM2 to tell them by.
#   3. Cypher       the property names and the grouping the seed pack uses
#                   (name, acronym, surface, scheme; :RegionGroup, IN_GROUP),
#                   so queries written against app/static/packs/atlas still work.
#   4. relate clone --to-snapshot-format json: the browser engine has no
#                   Parquet codec, and a native store writes Parquet.
#   5. A build report (size, sha256, counts, source, licence) next to the bundle.
#
# Prerequisites
#   - The Relate CLI, the same version as the engine the app pins (1.7.0).
#     RELATE_BIN names it; otherwise `relate` on PATH is used.
#   - spatially-relate's geo-import and geo-enrich installed as Relate
#     extensions, built from the checkout SPATIAL_REPO; the report records its
#     commit. The CLI finds extensions under
#     $XDG_CONFIG_HOME/relate/extensions (default ~/.config). To use a private
#     location, install them with XDG_CONFIG_HOME set and pass the same
#     directory here as SPATIAL_CONFIG_HOME. From a spatially-relate checkout:
#
#         cargo build --release --locked -p geo-import -p geo-enrich
#         for name in geo-import geo-enrich; do
#           mkdir -p "dist/$name"
#           cp "extensions/$name/package/extension.json" "target/release/$name" "dist/$name/"
#           XDG_CONFIG_HOME=/path/to/config relate extension install "$name" --from "./dist/$name"
#         done
#
#   - The source data: a checkout of https://github.com/IPCC-WG1/Atlas
#     (CC BY 4.0). ATLAS_REPO names it; otherwise it is cloned (depth 1) into
#     the work directory.
#   - git, gzip and python3 (standard library only) for the report.
#
# Optional environment
#   WORK             work directory (default: a new temporary directory, removed afterwards)
#   KEEP_RUN_RECORDS=1  keep spatially-relate's :GeoImportRun nodes. They carry
#                    run ids and timestamps, so the bundle then differs on
#                    every build. By default they are removed from the bundle
#                    and summarised in the report.
#
# Check the result in the browser engine with pipeline/check_atlas_bundle.mjs.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/../app/static/bundles/atlas-native.rl}"
relate="${RELATE_BIN:-relate}"
engine_wanted="1.7.0"
scheme="IPCC-WGI-reference-regions-v4"
source_file="reference-regions/$scheme.geojson"

# The CLI reports anonymous usage metrics unless told not to; a build has no
# reason to.
export RELATE_TELEMETRY=0
if [ -n "${SPATIAL_CONFIG_HOME:-}" ]; then export XDG_CONFIG_HOME="$SPATIAL_CONFIG_HOME"; fi

command -v "$relate" >/dev/null || { echo "build_atlas: no Relate CLI ($relate). Set RELATE_BIN." >&2; exit 2; }
engine="$("$relate" --version | sed -n 's/^Relate v//p' | head -n 1)"
[ "$engine" = "$engine_wanted" ] || { echo "build_atlas: Relate $engine found, the app pins $engine_wanted" >&2; exit 2; }
installed="$("$relate" extension list)"
for name in geo-import geo-enrich; do
	grep -q "^$name " <<<"$installed" || { echo "build_atlas: the $name extension is not installed (see the prerequisites in this script)" >&2; exit 2; }
done


# A version number does not name the code: record the commit, once it is sure
# that the installed extensions are the ones built there.
spatial="${SPATIAL_REPO:?build_atlas: set SPATIAL_REPO to the spatially-relate checkout the extensions were built from}"
for name in geo-import geo-enrich; do
	cmp -s "$spatial/target/release/$name" "${XDG_CONFIG_HOME:-$HOME/.config}/relate/extensions/$name/$name" ||
		{ echo "build_atlas: the installed $name is not the one built in $spatial" >&2; exit 2; }
done
[ -z "$(git -C "$spatial" status --porcelain --untracked-files=no)" ] || { echo "build_atlas: $spatial has uncommitted changes" >&2; exit 2; }
spatial_commit="$(git -C "$spatial" rev-parse HEAD)"

if [ -n "${WORK:-}" ]; then work="$WORK"; mkdir -p "$work"; else work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; fi
work="$(cd "$work" && pwd)"

if [ -n "${ATLAS_REPO:-}" ]; then
	atlas="$ATLAS_REPO"
else
	atlas="$work/Atlas"
	[ -d "$atlas/.git" ] || git clone --quiet --depth 1 https://github.com/IPCC-WG1/Atlas "$atlas"
fi
[ -f "$atlas/$source_file" ] || { echo "build_atlas: $atlas/$source_file not found" >&2; exit 2; }
revision="$(git -C "$atlas" rev-parse HEAD)"

store="$work/atlas-store"
rm -rf "$store" "$work/atlas-native.rl"
q() { "$relate" query --database "$store" --mode jsonl "$@"; }

# 1. Import. The key is the region acronym. No --validate: seven features
#    (the circumpolar regions and those split at the antimeridian) fail the
#    2D topology check as written, and the convention stores them as they are.
(cd "$atlas" && "$relate" run geo-import "$source_file" --label Region --key Acronym --strict --json -d "$store") >"$work/import.json"

# 2. Adjacency. Cuts along the antimeridian and at a pole are not boundaries.
"$relate" run geo-enrich --from Region --predicate touches --props sharedBoundaryM --json -d "$store" >"$work/touches.json"
"$relate" run geo-enrich --from Region --predicate overlaps --type OVERLAPS \
	--props sharedBoundaryM --props overlapAreaM2 --json -d "$store" >"$work/overlaps.json"
# The regions are a partition of the globe, so a real overlap would be an error in the source.
large="$(q --read-only 'MATCH (a:Region)-[o:OVERLAPS]->(b:Region) WHERE o.overlapAreaM2 > 0.01 * a.areaM2 OR o.overlapAreaM2 > 0.01 * b.areaM2 RETURN a.key AS key, b.key AS other')"
! grep -q '"key"' <<<"$large" || { echo "build_atlas: regions overlap by more than 1%: $large" >&2; exit 1; }
q 'MATCH (a:Region)-[o:OVERLAPS]->(b:Region) WHERE NOT (a)-[:TOUCHES]-(b)
	CREATE (a)-[:TOUCHES {sharedBoundaryM: o.sharedBoundaryM, overlapAreaM2: o.overlapAreaM2}]->(b)' >/dev/null
q 'MATCH (:Region)-[o:OVERLAPS]->(:Region) DELETE o' >/dev/null

# 3. The seed pack's property names and grouping.
q 'CREATE CONSTRAINT RegionGroup_key IF NOT EXISTS FOR (g:RegionGroup) REQUIRE g.key IS UNIQUE' >/dev/null
q --param "scheme=\"$scheme\"" '
	MATCH (r:Region)
	SET r.name = r.Name, r.acronym = r.Acronym, r.surface = r.Type, r.scheme = $scheme
	WITH r
	MERGE (g:RegionGroup {key: r.Continent})
	  ON CREATE SET g.name = reduce(s = "", p IN split(r.Continent, "-") |
	    s + CASE WHEN s = "" THEN "" ELSE "-" END + toUpper(left(p, 1)) + toLower(substring(p, 1)))
	MERGE (r)-[:IN_GROUP]->(g)' >/dev/null

if [ "${KEEP_RUN_RECORDS:-0}" != "1" ]; then
	q 'MATCH (n:GeoImportRun) DETACH DELETE n' >/dev/null
fi

q --read-only 'MATCH (n) UNWIND labels(n) AS label RETURN "label" AS kind, label AS name, count(*) AS n ORDER BY name' >"$work/counts.jsonl"
q --read-only 'MATCH ()-[r]->() RETURN "type" AS kind, type(r) AS name, count(*) AS n ORDER BY name' >>"$work/counts.jsonl"
lonely="$(q --read-only 'MATCH (r:Region) WHERE NOT (r)-[:TOUCHES]-() RETURN r.key AS key')"
! grep -q '"key"' <<<"$lonely" || { echo "build_atlas: regions without a neighbour: $lonely" >&2; exit 1; }

# 4. Republish with a JSON checkpoint, as one file.
"$relate" clone --to-snapshot-format json "$store" "$work/atlas-native.rl"

# The bundle must open read-only and hold what the store held.
"$relate" query --database "$work/atlas-native.rl" --read-only --mode jsonl \
	'MATCH (n) UNWIND labels(n) AS label RETURN "label" AS kind, label AS name, count(*) AS n ORDER BY name' >"$work/bundle-counts.jsonl"
"$relate" query --database "$work/atlas-native.rl" --read-only --mode jsonl \
	'MATCH ()-[r]->() RETURN "type" AS kind, type(r) AS name, count(*) AS n ORDER BY name' >>"$work/bundle-counts.jsonl"
cmp -s "$work/counts.jsonl" "$work/bundle-counts.jsonl" ||
	{ echo "build_atlas: the bundle's counts differ from the store's" >&2; exit 1; }

mkdir -p "$(dirname "$out")"
cp "$work/atlas-native.rl" "$out"
chmod 644 "$out"

# 5. The report.
python3 - "$out" "$work" "$engine" "$revision" "$atlas/$source_file" "$source_file" "${KEEP_RUN_RECORDS:-0}" "$spatial_commit" <<'PY'
import datetime, gzip, hashlib, json, sys
from pathlib import Path

out, work, engine, revision, source_path, source_file, keep_runs, spatial_commit = sys.argv[1:9]
out, work = Path(out), Path(work)
data = out.read_bytes()
counts = [json.loads(line) for line in (work / "counts.jsonl").read_text().splitlines() if line]
labels = {c["name"]: c["n"] for c in counts if c["kind"] == "label"}
types = {c["name"]: c["n"] for c in counts if c["kind"] == "type"}
runs = [json.loads((work / name).read_text()) for name in ("import.json", "touches.json", "overlaps.json")]
source = Path(source_path).read_bytes()
today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
report = {
    "bundle": out.name,
    "bytes": len(data),
    "gzip_bytes": len(gzip.compress(data, 9, mtime=0)),
    "sha256": hashlib.sha256(data).hexdigest(),
    "nodes": sum(labels.values()),
    "relationships": sum(types.values()),
    "snapshot_format": "json",
    "engine": engine,
    "labels": labels,
    "relationship_types": types,
    "build": {
        "name": "atlas-native",
        "builder": "pipeline/build_atlas.sh",
        "built": today,
        "licence": "CC-BY-4.0",
        "sources": [
            {
                "name": f"IPCC-WG1/Atlas repository: {source_file}",
                "url": "https://github.com/IPCC-WG1/Atlas",
                "revision": revision,
                "sha256": hashlib.sha256(source).hexdigest(),
                "licence": "CC-BY-4.0",
                "retrieved": datetime.date.fromtimestamp(Path(source_path).stat().st_mtime).isoformat(),
                "attribution": "Iturbide, M., Fernández, J., Gutiérrez, J.M. et al. Implementation of FAIR principles in the IPCC: the WGI AR6 Atlas repository. Scientific Data 9, 629 (2022). https://doi.org/10.1038/s41597-022-01739-y. Regions defined in Iturbide et al. (2020), https://doi.org/10.5194/essd-12-2959-2020.",
            }
        ],
        "tools": {
            "relate": engine,
            "spatially-relate": {"commit": spatial_commit, **{run["tool"]: run["toolVersion"] for run in runs}},
        },
        "runs": [
            {
                "tool": run["tool"],
                "status": run["status"],
                "message": run["message"],
                "nodesCreated": run["nodesCreated"],
                "relationshipsCreated": run["relationshipsCreated"],
                "propertiesSet": run["propertiesSet"],
                "skipped": run["skipped"],
                "warnings": run["warnings"],
            }
            for run in runs
        ],
        "run_records_in_bundle": keep_runs == "1",
        "spatial": {
            "convention": "spatially-relate geometry-as-properties (docs/conventions.md)",
            "properties": ["key", "loc", "geom", "geomType", "bbox", "srid", "areaM2", "perimeterM"],
            "touches": "Regions that share a border or a corner; overlapAreaM2 is set where the published outlines overlap instead of meeting",
            "indexes": ["Region_key (RANGE)", "Region_loc (POINT)"],
        },
        # The published regions with their own names and outlines: nothing stands in for other data.
        "placeholder": False,
    },
}
out.with_suffix(".json").write_text(json.dumps(report, indent="\t", ensure_ascii=False) + "\n", "utf-8")
print(json.dumps({k: report[k] for k in ("bundle", "bytes", "gzip_bytes", "sha256", "nodes", "relationships", "engine")}))
PY
