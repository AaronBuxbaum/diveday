import type * as tables from "../site-analytics";
import type { TableFactsOf } from "./table-facts";

const OURS =
  "DiveDay's own count of its pages, not a shop record (ADR 20270102-site-analytics-in-our-database)";

export const siteAnalyticsFacts = {
  siteVisits: {
    retention: "window",
    export: { excluded: OURS },
    erasure: {
      outside:
        "a page opened by a browser: a page, a source, a time zone and a code that changes every day, and no person",
    },
  },
  pageSpeeds: {
    retention: "window",
    export: { excluded: OURS },
    erasure: { outside: "how fast a page opened, and no person" },
  },
} satisfies TableFactsOf<typeof tables>;
