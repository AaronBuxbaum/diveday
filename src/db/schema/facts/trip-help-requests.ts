import type * as tables from "../trip-help-requests";
import type { TableFactsOf } from "./table-facts";

export const tripHelpRequestsFacts = {
  tripHelpRequests: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
