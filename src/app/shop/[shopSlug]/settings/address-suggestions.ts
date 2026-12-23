import type { AddressLookupResult, PlaceSuggestion } from "@/lib/shop-setup/address-lookup";

/** What stands under the search box: nothing, the open list, or why there is no list. */
export type AddressSuggestions =
  | { at: "idle" }
  | { at: "open"; suggestions: PlaceSuggestion[]; active: number | null }
  | { at: "none" }
  | { at: "resting" }
  | { at: "failed" };

export type AddressSuggestionsEvent =
  | { type: "closed" }
  | { type: "answered"; result: AddressLookupResult }
  | { type: "pointed"; index: number }
  | { type: "stepped"; by: 1 | -1 };

function answered(result: AddressLookupResult): AddressSuggestions {
  switch (result.status) {
    case "ok":
      return result.suggestions.length === 0
        ? { at: "none" }
        : { at: "open", suggestions: result.suggestions, active: null };
    case "rate_limited":
      return { at: "resting" };
    case "failed":
    case "not_configured":
      return { at: "failed" };
    case "too_short":
      return { at: "idle" };
  }
}

export function addressSuggestionsReducer(
  list: AddressSuggestions,
  event: AddressSuggestionsEvent,
): AddressSuggestions {
  if (event.type === "closed") return { at: "idle" };
  if (event.type === "answered") return answered(event.result);
  if (list.at !== "open") return list;
  if (event.type === "pointed") return { ...list, active: event.index };
  const count = list.suggestions.length;
  const from = list.active ?? (event.by === 1 ? -1 : count);
  return { ...list, active: (from + event.by + count) % count };
}
