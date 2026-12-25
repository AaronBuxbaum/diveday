import type {
  AgencyCheckOffer,
  AgencyCheckResult,
  AgencyListedAddResult,
} from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import { checkedRecently } from "@/lib/certifications/agency-check";
import type {
  AgencyCheckableCard,
  AgencyCheckQueueSummary,
} from "@/lib/certifications/agency-check-queue";
import { nowDate } from "@/lib/time/clock";
import type { AgencyCheckFailure } from "./agency-check-outcome";

/** `agencyCheckAction`, bound to the shop on the server; the diver is the card's. */
export type AgencyCheckHostAction = (
  personId: string,
  previous: AgencyCheckResult,
  formData: FormData,
) => Promise<AgencyCheckResult>;

/** `addAgencyListedCardsAction`, bound to the shop on the server; the diver is the card's. */
export type AgencyListedHostAction = (
  personId: string,
  previous: AgencyListedAddResult,
  formData: FormData,
) => Promise<AgencyListedAddResult>;

/** A given and family name as the agency may hold them. */
export type AgencyCheckNames = { firstName: string; lastName: string };

/** Where one card's check stands on this page. */
export type AgencyCheckCardState =
  | { phase: "checking" }
  | {
      phase: "settled";
      result: AgencyCheckResult;
      /** The extension came back with no page: nothing was judged or written. */
      failure: AgencyCheckFailure;
      /** Pressed on its own row ("one"), or one card of a departure's "Check all". */
      via: "one" | "all";
      /**
       * The page the server judged, kept only when its match offered the diver's other cards (layer
       * 3), so a tick posts the same text back, and dropped once they are filed (S5).
       */
      pageText?: string;
      /** The offer's cards were filed: it stays on screen saying so, with no page kept. */
      listedAdded?: true;
    };

/** Where a departure's "Check all" stands. */
export type AgencyCheckQueueState =
  | { phase: "idle" }
  | { phase: "running"; done: number; total: number }
  | ({ phase: "ended"; total: number } & AgencyCheckQueueSummary<AgencyCheckableCard>);

/**
 * The cards a "Check all" would still send: those this page has not already settled with a verdict
 * from the agency's page.
 */
export function agencyCheckCardsToRun(
  cards: readonly AgencyCheckableCard[],
  states: Record<string, AgencyCheckCardState>,
  nowMs: number = nowDate().getTime(),
): AgencyCheckableCard[] {
  return cards.filter((card) => {
    if (card.agency === "ssi") return false;
    // Checked in the last day, by anyone: its verdict is on its row (extension-certs-12).
    if (checkedRecently(card.lastCheck, nowMs)) return false;
    const state = states[card.certificationId];
    return !(state?.phase === "settled" && state.failure === null && state.result !== null);
  });
}

/**
 * The other cards a match's page offered for this card, while the page text
 * to post them with is kept or once they are filed; null for anything else.
 */
export function agencyListedOffers(
  state: AgencyCheckCardState | undefined,
): readonly AgencyCheckOffer[] | null {
  if (state?.phase !== "settled" || !(state.pageText || state.listedAdded)) return null;
  const result = state.result;
  return result?.ok === true && result.verdict === "match" && result.offers?.length
    ? result.offers
    : null;
}
