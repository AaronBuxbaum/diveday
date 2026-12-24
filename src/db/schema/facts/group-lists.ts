import type * as tables from "../group-lists";
import type { TableFactsOf } from "./table-facts";

export const groupListsFacts = {
  groupLists: {
    retention: "window",
    export: {
      excluded: "the trip leader's own list, naming no shop and deleted a month after the trip",
    },
  },
  groupListDivers: {
    retention: { outside: "cascades with its group list, which has the window" },
    export: {
      excluded: "the trip leader's own list, naming no shop and deleted a month after the trip",
    },
  },
} satisfies TableFactsOf<typeof tables>;
