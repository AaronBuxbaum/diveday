import type * as tables from "../boat-safety-snapshots";
import type { TableFactsOf } from "./table-facts";

export const boatSafetySnapshotsFacts = {
  departureBoatSafetySnapshots: {
    retention: { outside: "one row per departure, read as part of its departure log" },
    export: "file",
    erasure: {
      kept: "the hull's papers, radio and notices as they stood when the boat left: the boat's record, no diver",
    },
  },
} satisfies TableFactsOf<typeof tables>;
