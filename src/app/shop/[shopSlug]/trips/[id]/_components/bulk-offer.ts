import type { TripGuests } from "@/features/trips/trip-guests";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { toEmail } from "@/lib/people/email";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { seatsOnSale, spotsRemaining } from "@/lib/trips/trips";
import { requirementDemandsNothing } from "@/lib/waivers/requirement";
import type { BulkOfferBatch } from "./BulkOffer";
import type { WhoWantsInGroup } from "./FillSeatsCard";
import { type WhoWantsInRow, whoWantsInGroupsOf } from "./who-wants-in-rows";

/** The most people one "Offer seats" writes to. */
export const BULK_OFFER_LIMIT = 3;

/**
 * **Who "Offer seats" writes to**: the first few people in the fill card's own order (asked for
 * this departure, then for this date, then the last-minute list), each group as the card draws it.
 * Nobody is ranked by fit (ADR 20260813-wait-list-is-a-lead-list): this is the same line, read from
 * the top.
 */
export function bulkOfferCandidates(input: {
  groups: readonly WhoWantsInGroup[];
  openSeats: number;
  canOffer: boolean;
  soldElsewhere: boolean;
  /** The people holding a seat on this departure. */
  seated?: ReadonlySet<string>;
  /** The departure asks for a certification: only a checked card is picked. */
  barNeedsCard?: boolean;
}): WhoWantsInRow[] {
  if (!input.canOffer || input.soldElsewhere) return [];
  const limit = Math.min(BULK_OFFER_LIMIT, input.openSeats);
  const picked: WhoWantsInRow[] = [];
  const seen = new Set<string>();
  // Seen by interest, by person and by address: whichever names them first.
  const firstSight = (row: WhoWantsInRow) => {
    const keys = [
      `interest:${row.interestId}`,
      row.personId ? `person:${row.personId}` : null,
      row.email ? `email:${toEmail(row.email)}` : null,
    ].filter((key): key is string => key !== null);
    const fresh = keys.every((key) => !seen.has(key));
    for (const key of keys) seen.add(key);
    return fresh;
  };
  for (const group of input.groups) {
    for (const row of [...group.rows, ...(group.more ?? [])]) {
      if (picked.length >= limit) return picked;
      if (!firstSight(row)) continue;
      if (row.personId && input.seated?.has(row.personId)) continue;
      if (row.offeredAt || row.belowBar || !row.email) continue;
      if (input.barNeedsCard && (!row.certification || row.certification.unchecked)) continue;
      picked.push(row);
    }
  }
  return picked;
}

/** What `fillingBulkOffer` reads of a departure's guests. */
export type FillingOfferGuests = Pick<
  TripGuests,
  | "trip"
  | "roster"
  | "cancelled"
  | "interests"
  | "dateInterests"
  | "lastMinute"
  | "certificationSummaries"
  | "dealRequirement"
>;

/**
 * Filling's batch for one departure, from what `getTripGuests` read: the page's primary and the
 * fill card both ask here, so the button is drawn exactly when the card has a batch to open.
 */
export function fillingBulkOffer(input: {
  guests: FillingOfferGuests;
  canOffer: boolean;
  soldElsewhere: boolean;
  t: StaffTranslator;
  locale: string;
  timezone: string;
}): WhoWantsInRow[] {
  const { guests, t, locale, timezone } = input;
  if (guests.cancelled) return [];
  return bulkOfferCandidates({
    groups: whoWantsInGroupsOf({ guests, t, locale, timezone }),
    openSeats: spotsRemaining(seatsOnSale(guests.trip)),
    seated: new Set(
      guests.roster
        .filter(({ booking }) => booking.status !== "cancelled")
        .map(({ booking }) => booking.personId),
    ),
    barNeedsCard: !requirementDemandsNothing(guests.dealRequirement),
    canOffer: input.canOffer,
    soldElsewhere: input.soldElsewhere,
  });
}

/** The batch in the words that name it: who gets the email, and the press. */
export function bulkOfferBatch(
  rows: readonly WhoWantsInRow[],
  t: StaffTranslator,
  locale: string,
): BulkOfferBatch {
  const count = rows.length;
  return {
    interests: rows.map(({ interestId, name, email }) => ({ interestId, name, email })),
    names: t("trips.clock.filling.offerNames", {
      names: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
        rows.map((row) => row.name),
      ),
    }),
    send: t("trips.clock.filling.sendOffers", { count }),
    next: t("trips.clock.filling.offerNext", { count }),
  };
}
