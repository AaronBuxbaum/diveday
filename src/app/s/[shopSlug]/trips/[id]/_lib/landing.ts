import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import { embedTripPath } from "@/lib/public-site/embed-routes";
import { publicTripPath } from "@/lib/public-site/public-routes";

/**
 * Where a booking finishes, decided once so paying and not paying land in the same place (ADR
 * 20260820-one-page-after-booking): the diver's own `/ready`, opened on the celebration by
 * `?booked=1`. The embed stays on its framed trip page with the read-only `confirm` token,
 * because `/ready/**` is outside the framing allowlist (ADR 20260726-schedule-embed) and a
 * guessed booking id must never be enough to see a booking. A token that failed to mint
 * degrades to the trip page, inside the frame when framed.
 */
export function landing({
  shopSlug,
  tripId,
  embed,
  readinessToken,
  confirmToken,
}: {
  shopSlug: string;
  tripId: string;
  embed: boolean | undefined;
  readinessToken: string | null;
  confirmToken: string | null;
}): string {
  if (embed) {
    const framed = embedTripPath(shopSlug, tripId);
    return confirmToken ? `${framed}?booking=${confirmToken}` : framed;
  }
  return readinessToken
    ? `${readinessLinkPath(readinessToken)}?booked=1`
    : publicTripPath(shopSlug, tripId);
}

/** A landing with one more query flag. */
export function withParam(path: string, param: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${param}`;
}
