// Types for terrain.mjs.
import type { ElevationGrid } from "./wdm-inundation.mjs";

export declare function terrain(kind: "coast" | "flat" | "rough", size: number): Pick<ElevationGrid, "rows" | "cols" | "elevation" | "sea">;
