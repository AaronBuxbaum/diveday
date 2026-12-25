import type * as tables from "../assists";
import type { TableFactsOf } from "./table-facts";

export const assistsFacts = {
  claudeUsage: {
    retention: "window",
    export: { excluded: "DiveDay's billing ledger for Claude calls, not the shop's records" },
    erasure: {
      outside:
        "one row per Claude call: a feature code, a model, token counts and a cost, with no person and no words",
    },
  },
  claudeCallContent: {
    retention: "window",
    export: {
      excluded: "DiveDay's 30-day debugging log of Claude calls, never carried out of DiveDay",
    },
    erasure: {
      outside:
        "what one Claude call said, kept 30 days: the shop's instructions and context and the request's text, which can quote a diver's message, a duplicate check's names and dates of birth, a gear note or a review, with no key to anyone. Every erasure deletes every row for the shop, since no match finds one diver's words reliably",
    },
  },
  claudeCallContentErasures: {
    retention: { outside: "one per-shop erasure stamp, overwritten, never a trail" },
    export: { excluded: "when the shop last erased anyone; machinery, no shop record" },
    erasure: { outside: "when the shop last erased anyone: a shop and an instant, no person" },
  },
  claudeDemoSpend: {
    retention: {
      outside: "the demo allowance's ledger, one row per month",
    },
    export: { excluded: "what every minted demo together spent on Claude; no shop's record" },
    erasure: { outside: "a month and every minted demo's Claude spend; no person" },
  },
  assistResults: {
    retention: "window",
    export: { excluded: "derived, and asked again on demand" },
    erasure: {
      outside:
        "an assist's answer about the shop: review flag codes and theme titles holding review ids (each quote is read from its review row, so erasing the review erases the quote), and the Monday read's sentences built from shop-wide counts. No person",
    },
  },
  shopTextTranslations: {
    retention: { outside: "the shop's own words in Spanish, kept while the original is" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing its other columns do not",
      sourceDigest: "worked out again from the original on import",
      createdAt: "when DiveDay wrote the row",
    },
    erasure: {
      outside:
        "the shop's own descriptions and briefings in Spanish, about its trips, courses and sites. No person",
    },
  },
} satisfies TableFactsOf<typeof tables>;
