import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import type { getReviewsPage } from "@/features/after-the-dive/reviews-page";
import { STAFF_PULSE_CATEGORY_KEYS } from "@/i18n/next-dive-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate } from "@/lib/time/format";
import { markPulseAddressedAction } from "../actions";

/** The private pulses nobody has answered yet, each with the act that closes it. */
export function OpenPulses({
  pulses,
  shopSlug,
  locale,
  timezone,
  t,
}: {
  pulses: Awaited<ReturnType<typeof getReviewsPage>>["openPulses"];
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  if (pulses.length === 0) return null;
  return (
    <SectionCard title={t("reviews.pulseTitle")}>
      <ul className="divide-y divide-border">
        {pulses.map((pulse) => (
          <li
            key={pulse.id}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 sm:items-center"
          >
            <div className="min-w-56 flex-1">
              <p className="text-base font-semibold">
                {pulse.categories
                  .map((category) => t(STAFF_PULSE_CATEGORY_KEYS[category]))
                  .join(" · ")}
              </p>
              {pulse.note ? (
                <p className="mt-1 break-words text-base text-pretty">{pulse.note}</p>
              ) : null}
              <p className="mt-1 text-xs text-muted">
                {t.rich("reviews.pulseMeta", {
                  diverName: pulse.diverName,
                  tripTitle: pulse.tripTitle,
                  date: formatShortDate(pulse.tripStartsAt, locale, timezone),
                  diver: (chunks) => (
                    <Link
                      href={shopPath(shopSlug, "divers", pulse.personId)}
                      className="font-medium text-primary hover:underline"
                    >
                      {chunks}
                    </Link>
                  ),
                  trip: (chunks) => (
                    <Link
                      href={shopPath(shopSlug, "trips", pulse.tripId)}
                      className="font-medium text-primary hover:underline"
                    >
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
            </div>
            <form action={markPulseAddressedAction} className="max-sm:ms-auto">
              <input type="hidden" name="pulseId" value={pulse.id} />
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                ariaLabel={`${t("reviews.pulseMarkAddressed")} — ${pulse.diverName}`}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("reviews.pulseMarkAddressed")}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
