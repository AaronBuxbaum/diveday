"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { LEAD_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { embedCalendarPath } from "@/lib/public-site/embed-routes";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

export function TripSailedNotice({ shopSlug, embed }: { shopSlug: string; embed?: boolean }) {
  const t = useTranslations("booking");
  return (
    // Type only, no card: a sailed trip has nothing to sell and nothing to do
    // here, so it must not wear the same box as a live booking form — a state
    // with no action gets no frame (design/principles.md #10, remove until it
    // breaks). The one link is the whole surface.
    <section>
      <h2 className={`${SECTION_TITLE_CLASS} text-muted`}>{t("sailedHeading")}</h2>
      <p className="mt-1 text-muted">
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="font-medium text-primary hover:underline"
        >
          {t("sailedCheckSchedule")}
        </Link>{" "}
        {t("sailedForNext")}
      </p>
    </section>
  );
}

/**
 * A cancelled trip's own soft landing (task 13) — before this it fell through
 * to the same `notFound()` as a typo'd URL, a bare 404 with no way back for a
 * diver who followed a saved or shared link. `contactEmail` is optional: a
 * shop that hasn't set one just gets the schedule link.
 */
export function CancelledTripNotice({
  shopSlug,
  embed,
  contactEmail,
}: {
  shopSlug: string;
  embed?: boolean;
  contactEmail?: string | null;
}) {
  const t = useTranslations("booking");
  return (
    // This is very nearly the whole page a saved link lands on, so it speaks
    // in the masthead's own type rather than from inside a small gray box —
    // and like the sailed state, a departure with nothing to do gets no frame.
    <section>
      <h2 className={`${LEAD_TITLE_CLASS} text-balance`}>{t("cancelledHeading")}</h2>
      <p className="mt-2 text-muted">
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="font-medium text-primary hover:underline"
        >
          {t("sailedCheckSchedule")}
        </Link>{" "}
        {t("cancelledBody")}
      </p>
      {contactEmail ? (
        <p className="mt-2 text-muted">{t("cancelledContact", { contact: contactEmail })}</p>
      ) : null}
    </section>
  );
}

export function ConditionsHoldSection() {
  const t = useTranslations("booking");
  return (
    // Quiet type, not a second warning box: the conditions-hold banner under
    // the masthead already carries the warning tone, and `holdBody` points
    // back up at it. Two amber cards saying adjacent things was the page
    // warning the diver twice about one fact (design/principles.md #9).
    <section>
      <h2 className={SECTION_TITLE_CLASS}>{t("holdHeading")}</h2>
      <p className="mt-1 text-muted">{t("holdBody")}</p>
    </section>
  );
}
