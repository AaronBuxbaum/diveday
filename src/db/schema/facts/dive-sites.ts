import type * as tables from "../dive-sites";
import type { TableFactsOf } from "./table-facts";

export const diveSitesFacts = {
  diveSites: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    people: {
      planningNoteByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who wrote down what the site was like",
      },
    },
  },
  globalDiveSites: {
    retention: { outside: "shared catalog content, not a shop record; pruning breaks shop copies" },
    export: { excluded: "DiveDay's shared catalog; the shop's copies export" },
  },
  globalDiveSiteVersions: {
    retention: { outside: "shared catalog content, not a shop record; pruning breaks shop copies" },
    export: { excluded: "DiveDay's shared catalog; the shop's copies export" },
  },
  diveSiteCreatures: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  marineLifeRequests: {
    retention: {
      outside: "a request to extend the shared catalog, kept with the catalog rather than aged out",
    },
    export: {
      excluded:
        "correspondence with DiveDay as the vendor, not a shop record (ADR 20260813-marine-life-is-diveday-copy)",
    },
    people: {
      requestedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer asked for the species",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
