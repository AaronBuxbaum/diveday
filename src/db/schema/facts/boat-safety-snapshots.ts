import type * as tables from "../boat-safety-snapshots";
import type { TableFactsOf } from "./table-facts";

export const boatSafetySnapshotsFacts = {
  departureBoatSafetySnapshots: {
    retention: { outside: "one row per departure, read as part of its departure log" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
