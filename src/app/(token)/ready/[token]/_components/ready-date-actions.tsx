import { Suspense } from "react";
import type { AppDb } from "@/db/client";
import { getReadyPageData } from "@/features/boarding/ready";
import type { ReadyPageData, ReadyThreadData } from "@/features/boarding/ready-page";
import { issueGroupSeatClaim, issuePartySeatClaims } from "@/features/bookings/seat-claims";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { theBoatIsHome } from "@/lib/boarding/thread-steps";
import { ReadyDateActions } from "./ReadyDateActions";

function openThread(data: ReadyPageData | null): ReadyThreadData | null {
  if (data?.kind !== "held" && data?.kind !== "live") return null;
  return data.departureCancelled || theBoatIsHome(data.detail.trip) ? null : data;
}

/** Shared authorized reads stay request-local and issue the party invitations once. */
export function readReadyActions(db: AppDb, bookingId: string, capabilityShopId: string) {
  const dataPromise = getReadyPageData(db, { shopId: capabilityShopId, bookingId });
  const partyClaimsPromise = dataPromise.then((data) =>
    openThread(data)
      ? issuePartySeatClaims(db, { shopId: capabilityShopId, leadBookingId: bookingId })
      : [],
  );
  const groupClaimPromise = Promise.all([dataPromise, partyClaimsPromise]).then(([data, seats]) =>
    data?.kind === "live" &&
    seats.some((seat) => !seat.claimed && !seat.differentDeparture && seat.claim)
      ? issueGroupSeatClaim(db, { shopId: capabilityShopId, leadBookingId: bookingId })
      : null,
  );
  return { dataPromise, partyClaimsPromise, groupClaimPromise };
}
export type ReadyActionReads = ReturnType<typeof readReadyActions>;

export function readyDateActions(
  dataPromise: ReadyActionReads["dataPromise"],
  partyClaimsPromise: ReadyActionReads["partyClaimsPromise"],
) {
  return (
    <Suspense fallback={null}>
      <StreamedDateActions dataPromise={dataPromise} partyClaimsPromise={partyClaimsPromise} />
    </Suspense>
  );
}

/** Optional header content never delays the booked first paint. */
async function StreamedDateActions({
  dataPromise,
  partyClaimsPromise,
}: {
  dataPromise: ReturnType<typeof getReadyPageData>;
  partyClaimsPromise: ReturnType<typeof issuePartySeatClaims>;
}) {
  const [loaded, seats] = await Promise.all([dataPromise, partyClaimsPromise]);
  const data = openThread(loaded);
  if (!data) return null;
  const t = diverTranslator(await requestLocale(data.shop.defaultLocale));
  return (
    <ReadyDateActions
      moveAsk={data.kind === "live" ? data.moveAsk : null}
      seats={seats.map(({ bookingId, claimed, differentDeparture, seatHeld, claim }) => ({
        bookingId,
        claimed,
        differentDeparture,
        seatHeld,
        hasInvitation: claim !== null,
      }))}
      t={t}
    />
  );
}
