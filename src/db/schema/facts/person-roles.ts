import type * as tables from "../person-roles";
import type { TableFactsOf } from "./table-facts";

export const personRolesFacts = {
  personRoles: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: { foldedInto: "people.csv and trip_assignments.csv `roles`" },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "leave",
        why: "a role belongs to the identity, not to its history",
        erase: "delete",
        eraseIn: "scrubPersonRecord",
        export: "own",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
