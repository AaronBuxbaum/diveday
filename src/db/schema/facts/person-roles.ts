import type * as tables from "../person-roles";
import type { TableFactsOf } from "./table-facts";

export const personRolesFacts = {
  personRoles: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: { foldedInto: "people.csv and trip_assignments.csv `roles`" },
  },
} satisfies TableFactsOf<typeof tables>;
