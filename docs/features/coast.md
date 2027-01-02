# Coastal flooding in Charleston

At `/coast`, pick a junction just outside the study area and a change in
mean sea level. The table compares the shortest drive to each hospital with
the drive back. One-way roads can leave one direction open when the other
is cut. **The flooding and access results are illustrative. Never use them
to plan emergency travel.**

## Try a threshold

1. Select the AR6 scenario SSP5-8.5, a stress test. Choose 2100 and the
   50th percentile. The pack gives a rise of 986 mm.
2. Switch to the fixed level and enter 986 mm. The two ways of choosing
   the same rise give the same flooded area, closures and routes.
3. With the slider focused, press the right arrow once. The water reaches
   700 mm above the EGM2008 geoid. Open the list of closed roads to find
   segments with that threshold. Press the left arrow to undo the change.

The map numbers match the hospital rows. The diamond is the selected start.
The fixed blue scale runs from zero depth to 3 m, with deeper cells drawn in
the same darkest shade. A thick line means at least one direction has closed.
Dashes mark a bridge or tunnel on the segment. The list gives the name, key
and closure height of each directed segment separately.

## From the gauge to flooded land

The **assessed** values come from the IPCC AR6 medium-confidence projections
of total relative sea-level change at the Charleston gauge. The pack gives
five quantiles for each of five scenarios at ten-year intervals from 2020 to
2150. They include land motion. The FaIR run elsewhere in the tab has no
effect here. Fixed levels let you explore the calculation, including a
deliberately dry extreme at −11 m.

Zero rise is the 1995–2014 gauge mean, used as a stand-in for present conditions.
It can already close roads. The [pack](../../packs/coast-charleston/README.md)
puts this mean at −287 mm in EGM2008. Add the selected rise to that height
and leave ground heights unchanged. The calculation uses whole millimetres
so that comparisons at exactly a surveyed centimetre include equality.

The [connected-inundation model](../../crates/wdm-inundation/README.md)
finds the lowest water height at which the sea can reach each cell. The
pack starts the sea in ocean cells and river cells joined to the ocean along
edges. Water can then cross edges **and corners** on the elevation grid.
Other water without a ground height blocks the search. The search cannot
follow a path beyond the edge of the grid.

The worker runs that search once. Each new water height floods every land
cell whose connection level is at or below it. Depth is water height minus
ground height. Area sums those cells on the WGS 84 ellipsoid, excluding the
sea. A low basin stays dry until the water can cross the high ground around it.

## From flooded cells to hospital access

The [place worker](../architecture/app-foundation.md#routing-in-a-place-worker)
opens a verified, read-only street bundle. Each `SEGMENT` is one direction
between two junctions. Its closure height is the lowest connection level
among its sampled cells. Raising the water can only add closures. The count
includes all closed directions, even where cars were already prohibited.
Bridge decks, tunnels, water and stretches outside the grid contribute no
ground samples. A segment with no samples stays open. A segment with a
bridge can still close on its ground-level approach.

Each hospital uses the nearest junction reachable by car from outside the
box on the dry network. For each corner, choose the nearest exterior junction
that can reach all hospital junctions dry. Both selections use local straight-line
distance with longitude scaled by the cosine of the target latitude and ties
broken by junction key. Keep these endpoints fixed across water levels.
The displayed offset to a hospital is separate from the road distance.

On opening, spatially-relate computes dry car distances for every start
and hospital in both directions. Its point closure in version 0.6.0 snaps
to the nearest street and closes both directions, which could close a dry
segment. Instead the access worker filters each directed segment by its own
threshold and runs Dijkstra's algorithm on the forward and reversed graphs,
using `lengthM` and omitting segments marked `car: false`. Before showing
results the app requires the dry searches to agree with the router on
reachability and to within a micrometre on distance. The table rounds
distances and their differences independently to whole metres.

“Unreachable” applies to the selected junctions and this network only.
Choosing another entrance can change the answer. Traffic, turn restrictions,
the drive from the junction to the door and hospital operations are outside
the calculation.

## What a millimetre step can tell you

It locates a change in the calculation. The uncertainty of the data is much
larger. The [manifest](../../packs/coast-charleston/manifest.json) reports
DeltaDTM's mean absolute error of 0.43 m and root mean square error of 0.72 m
across validation sites. The [terrain study](https://doi.org/10.1038/s41597-024-03091-9)
gives 68% confidence for steps of at least 1.48 m and 50% for 1 m, for the
paper's version with root mean square error of 0.74 m. These figures do
not estimate the probability of a particular road closing. The datum
conversion adds 0.167 m of uncertainty common to all water heights.
Removing embankments can make raised roads appear to flood too early.

This is still water. It omits tides, storm surge, waves, rain, drainage,
defences and any further adjustment for land motion since the terrain survey.
The [validation](../../validation/inundation/README.md) tests the calculation
against independent methods. There is no comparison with observed street
flooding in Charleston.

## Data and checks

The elevation and sea mask come from DeltaDTM v1.1.1. These and the AR6
projections are CC BY 4.0. NOAA's gauge record and datum conversion are
public domain. The [bundle report](../../app/static/bundles/coast-charleston.json)
records the Overture Maps release of 2026-12-16.0. The streets are
© OpenStreetMap contributors, Overture Maps Foundation, under **ODbL 1.0
(share-alike)**. The hospitals are under CDLA Permissive 2.0. The pack and
report give the full credits, changes and checksums.

Run `npm run e2e -- coast` from `app/` with Playwright and Chromium installed.
The [Node reference](../../app/e2e/lib/coast.mjs) reads the files independently.
At each of −11,000, 0, 986, 987, 1,563 and 2,799 mm it floods afresh from the
sea, integrates cell areas with Simpson's rule and finds shortest routes
with a queue-based Bellman–Ford search. The browser check compares the
flooded cell count, area, exact set of closed segment keys and all hospital
rows for the northwest start, including both changes and junction offsets. Area must agree within a relative 10⁻¹²
(exactly at zero), route lengths within 10⁻⁷ m. It also checks reversibility,
keyboard access, a worker crash and termination on leaving. The road and
map workers have one minute to reply. The check stops them without sending
an error event and advances the test clock to verify the failure notices.
A drag keeps one paired calculation running and just the latest request
waiting, so a slow road search cannot hold a queue of full depth arrays.

The check times the step from 986 to 987 mm in the tab, from input to the
table update and to drawing the new map. It checks that the connection
search ran only once and caps the place worker's combined Relate and spatial
WebAssembly linear memory at 554,000,000 bytes. This uses the same
`memory.buffer.byteLength` measure as the [multi-store spike](../spikes/02-multi-store.md#memory-per-worker).
It excludes JavaScript
heaps, the inundation, map and access workers and the rest of the browser.

### Finding a result again

Open **Where does this come from?** under the map. After the controls rest
for 1.5 seconds, Runs records the model version, WebAssembly hash, gauge
period, water height, neighbourhood, verified pack files and, for an assessed
rise, the scenario, year and quantile. The stored results are flooded area
and cell count. Changing only the starting point reuses the flood record.
The road calculation also needs the separate street bundle and start key.
Both the bundle checksum and the key are under **Sources and licences** on
this page. Distances use the fixed hospital junctions described above.

### Measurements

On 2027-01-02 in Chromium 153.0.8010.12 on Linux x86-64 (Xeon Platinum
8573C, four CPU quota, other tests running), with the Pages base path in
Vite preview, one step from 986 to 987 mm took 187.4 ms to the new table
and 491.3 ms to the painted map. Closed directions rose from 1,418 to
1,459. The peak place worker WebAssembly allocation was 336,789,504 bytes.
Leaving the page removed the store and terminated its worker. The other
four levels gave 0, 4, 4,756 and 15,346 closures respectively, in increasing
order of rise. Timings are observations of one run.
