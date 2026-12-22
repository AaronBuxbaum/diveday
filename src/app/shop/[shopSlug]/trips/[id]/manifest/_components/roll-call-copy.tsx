import Link from "next/link";
import type { ReactNode } from "react";
import type { LiveRefusalCopy } from "@/features/boarding/manifest-deck";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";

/** DiveDay's refusals of a live tap; "still blocked" links to that diver's own place on the Trip page. */
export function rollCallRefusals(
  t: StaffTranslator,
  shopSlug: string,
  tripId: string,
  bookingIds: readonly string[],
): LiveRefusalCopy {
  const blocked: Record<string, ReactNode> = {};
  for (const bookingId of bookingIds)
    blocked[bookingId] = t.rich("trips.rollCall.stillBlocked", {
      tripLink: (chunks) => (
        <Link href={`${shopPath(shopSlug, "trips", tripId)}#booking-${bookingId}`}>{chunks}</Link>
      ),
    });
  return {
    error: t("trips.rollCall.errorRefusal"),
    superseded: t("trips.rollCall.undoSuperseded"),
    boatFull: t("trips.rollCall.boatFull"),
    blocked,
  };
}
