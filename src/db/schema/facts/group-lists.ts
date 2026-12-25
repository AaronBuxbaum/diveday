import type * as tables from "../group-lists";
import type { TableFactsOf } from "./table-facts";

export const groupListsFacts = {
  groupLists: {
    retention: "window",
    export: {
      excluded: "the trip leader's own list, naming no shop and deleted a month after the trip",
    },
    erasure: {
      outside:
        "a trip leader's own list for someone else's boat, with no shop behind it, so no shop's erasure reaches it. It is purged 30 days after its trip, and the leader can delete it sooner",
    },
  },
  groupListDivers: {
    retention: { outside: "cascades with its group list, which has the window" },
    export: {
      excluded: "the trip leader's own list, naming no shop and deleted a month after the trip",
    },
    erasure: {
      outside:
        "the divers on a trip leader's list: no shop holds them, so no shop's erasure reaches them. They go with their list, 30 days after its trip or when the leader deletes it",
    },
  },
} satisfies TableFactsOf<typeof tables>;
