import type { AppDb } from "@/db/client";
import { previewPartyPayment } from "@/features/money/payment-marks";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { readMarkRetry, readPartyAsk } from "@/lib/money/payment-marks";
import { type FormNotice, noticeForForm } from "@/lib/platform/staff-notices";
import { deskFormNotice } from "../_arrivals/notices";
import type { PartyPreview } from "./roster-model";
import { resolveTripNotice } from "./TripNoticeBanner";
import { pageNoticesFor } from "./trip-notice-views";
import type { TripPageSearchParams } from "./trip-search-params";

/** **The page's one resolution of `?notice=`**, handed to the section it belongs to. */
export function tripPageNotices(
  input: Parameters<typeof resolveTripNotice>[0] & { t: StaffTranslator },
) {
  const { notice, t } = input;
  const tripNotice: FormNotice | undefined = resolveTripNotice(input) ?? deskFormNotice(notice, t);
  const pageNotices = pageNoticesFor(tripNotice);
  return {
    tripNotice,
    lifecycleStatus: noticeForForm(tripNotice, "lifecycle"),
    ...pageNotices,
    rosterPageNotice: pageNotices.rosterPageNotice
      ? {
          ...pageNotices.rosterPageNotice,
          moveRefusalOrigin: notice?.startsWith("seat-move-") ? input.bid : undefined,
        }
      : undefined,
  };
}

/** **What a refused or half-done Paid mark carries back to the roster.** */
export async function paymentAsks(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    notice: string | undefined;
    bookingId: string | undefined;
    params: TripPageSearchParams;
  },
): Promise<{
  paymentMarkRetry:
    | ({ bookingId: string } & NonNullable<ReturnType<typeof readMarkRetry>>)
    | undefined;
  partyPreview: PartyPreview | undefined;
}> {
  const { notice, bookingId, params } = input;
  const retry = notice?.startsWith("payment-")
    ? readMarkRetry({
        status: params.markStatus,
        amount: params.markAmount,
        method: params.markMethod,
      })
    : null;
  const ask =
    notice === "party-preview"
      ? readPartyAsk({
          lead: params.partyLead,
          amount: params.partyAmount,
          method: params.partyMethod,
        })
      : null;
  const split = ask
    ? await previewPartyPayment(db, {
        shopId: input.shopId,
        tripId: input.tripId,
        leadBookingId: ask.leadBookingId,
        amountCents: ask.amountCents,
      })
    : null;
  return {
    paymentMarkRetry: retry && bookingId ? { bookingId, ...retry } : undefined,
    partyPreview:
      ask && split?.kind === "split"
        ? {
            ...ask,
            shares: split.shares,
            unspentCents: split.unspentCents,
            owedCents: split.owedCents,
          }
        : undefined,
  };
}
