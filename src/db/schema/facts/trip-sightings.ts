import type * as tables from "../trip-sightings";
import type { TableFactsOf } from "./table-facts";

export const tripSightingsFacts = {
  tripSightings: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
