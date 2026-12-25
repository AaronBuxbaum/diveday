import type * as tables from "../dive-sites";
import type { TableFactsOf } from "./table-facts";

export const diveSitesFacts = {
  diveSites: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    exportWithout: {
      slug: "the address of its page here; the import makes a new one from the name",
      sourceTemplateId: "provenance in DiveDay's catalog, not the shop's",
      sourceTemplateVersion: "provenance in DiveDay's catalog, not the shop's",
      templateUpdateUndo: "a one-time undo for applying a template, not part of the briefing",
      rowVersion: "counts saves in this installation's editor",
    },
    erasure: { kept: "a place, its briefing and its conditions" },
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
    erasure: { outside: "DiveDay’s catalog of sites" },
  },
  globalDiveSiteVersions: {
    retention: { outside: "shared catalog content, not a shop record; pruning breaks shop copies" },
    export: { excluded: "DiveDay's shared catalog; the shop's copies export" },
    erasure: { outside: "that catalog's own history" },
  },
  diveSiteCreatures: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: { kept: "which catalog species a site lists" },
  },
  marineLifeRequests: {
    retention: {
      outside: "a request to extend the shared catalog, kept with the catalog rather than aged out",
    },
    export: {
      excluded:
        "correspondence with DiveDay as the vendor, not a shop record (ADR 20260813-marine-life-is-diveday-copy)",
    },
    erasure: { kept: "a staff member’s search for a species DiveDay does not carry" },
    people: {
      requestedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer asked for the species",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
