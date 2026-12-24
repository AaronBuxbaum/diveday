import type * as tables from "../trips";
import type { TableFactsOf } from "./table-facts";

export const tripsFacts = {
  tripSeries: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripSeriesSkips: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripsWithDeleted: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  tripScheduleDays: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  executedDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  tripRequirements: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
