import type { DbExecutor } from "@/db/client";
import { recordDiverOwnLocaleForBooking } from "@/db/people/people";
import { requestFirstHandLocale } from "@/i18n/request";

/** Records only the submitter's own locale after the booking is committed. */
export async function recordLeadBookerLocale(
  db: DbExecutor,
  seat: { shopId: string; bookingId: string },
) {
  const locale = await requestFirstHandLocale();
  await recordDiverOwnLocaleForBooking(db, { ...seat, locale });
  return locale;
}
