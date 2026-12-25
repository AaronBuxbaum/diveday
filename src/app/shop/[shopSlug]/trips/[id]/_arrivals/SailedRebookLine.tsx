import Link from "next/link";
import { tapTargetLinkClass } from "@/components/ui/button";
import type { SailedRebooking } from "@/features/bookings/sailed-rebooking";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { OfferDayForm } from "./NoShowScript";

/**
 * **One sailed diver's next dive, under their name**: "Booked Sat 11:30 AM" and nothing more, or
 * "Nothing else booked · Thu 7:00 AM has 3 seats" with "Add them" and "Email them this date", the
 * no-show salvage's two doors. Not on paper: the printed record is who sailed.
 */
export function SailedRebookLine({
  next,
  shopSlug,
  diver,
  formatWhen,
  offerAction,
  t,
}: {
  next: SailedRebooking;
  shopSlug: string;
  diver: { id: string; name: string };
  formatWhen: (startsAt: Date) => string;
  offerAction: (formData: FormData) => Promise<void>;
  t: StaffTranslator;
}) {
  const when = formatWhen(next.startsAt);
  const box = "flex flex-wrap items-center gap-x-4 gap-y-1 pb-3 text-sm";
  if (next.kind === "booked") {
    return (
      <div className={box}>
        <p className="text-muted">{t("checkIn.sailedRebook.booked", { when })}</p>
      </div>
    );
  }
  const day = { name: diver.name, title: next.title, when };
  return (
    <div className={box}>
      <p className="text-muted">
        {t("checkIn.sailedRebook.open", { when, seats: next.seatsLeft })}
      </p>
      <Link
        href={`/shop/${shopSlug}/trips/${next.tripId}?add=1&person=${encodeURIComponent(diver.id)}`}
        aria-label={t("checkIn.sailedRebook.addAriaLabel", day)}
        className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
      >
        {t("checkIn.sailedRebook.add")}
      </Link>
      <OfferDayForm
        action={offerAction}
        tripId={next.tripId}
        personId={diver.id}
        ariaLabel={t("checkIn.noShow.offerAriaLabel", day)}
        t={t}
      />
    </div>
  );
}
