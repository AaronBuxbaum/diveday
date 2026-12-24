import type * as tables from "../interests";
import type { TableFactsOf } from "./table-facts";

export const interestsFacts = {
  interests: {
    retention: { outside: "contact data, kept until requested erasure" },
    export: "file",
  },
  dateRequestOfferBookings: {
    retention: { outside: "removed with either record it links" },
    export: "file",
  },
  interestReplies: {
    retention: {
      outside:
        "cascades with the date interest it answers, and blanked by the erasure that blanks it",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
