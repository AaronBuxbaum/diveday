import type * as tables from "../assists";
import type { TableFactsOf } from "./table-facts";

export const assistsFacts = {
  claudeUsage: {
    retention: "window",
    export: { excluded: "DiveDay's billing ledger for Claude calls, not the shop's records" },
  },
  claudeCallContent: {
    retention: "window",
    export: {
      excluded: "DiveDay's 30-day debugging log of Claude calls, never carried out of DiveDay",
    },
  },
  claudeCallContentErasures: {
    retention: { outside: "one per-shop erasure stamp, overwritten, never a trail" },
    export: { excluded: "when the shop last erased anyone; machinery, no shop record" },
  },
  claudeDemoSpend: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "what every minted demo together spent on Claude; no shop's record" },
  },
  assistResults: {
    retention: "window",
    export: { excluded: "derived, and asked again on demand" },
  },
  shopTextTranslations: {
    retention: { outside: "the shop's own words in Spanish, kept while the original is" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
