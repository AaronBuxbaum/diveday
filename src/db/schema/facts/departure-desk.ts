import type * as tables from "../departure-desk";
import type { TableFactsOf } from "./table-facts";

export const departureDeskFacts = {
  lostItems: { retention: "window", export: "file" },
  departureNotes: { retention: "window", export: "file" },
  boardingObservations: {
    retention: "unbounded",
    export: {
      excluded: "a dock tap waiting for its seat; the outcome is the seat and its activity line",
    },
  },
} satisfies TableFactsOf<typeof tables>;
