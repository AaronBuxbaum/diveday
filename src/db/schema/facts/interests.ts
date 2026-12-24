import type * as tables from "../interests";
import type { TableFactsOf } from "./table-facts";

export const interestsFacts = {
  interests: {
    retention: { outside: "contact data, kept until requested erasure" },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubInterests",
        export: "own",
      },
      createdByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who raised the interest or sent the offer",
      },
      charterQuotedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer sent the charter quote",
      },
    },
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
    people: {
      sentByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer answered the date request (issue #2555)",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
