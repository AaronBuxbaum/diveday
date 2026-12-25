import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { tapTargetLinkClass } from "@/components/ui/button";
import { TONE_PANEL_LG_CLASS } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** The moment a shop becomes bookable, said out loud. */
export function FirstBookableCard({
  scheduleUrl,
  scheduleHref,
  title,
  seriesCount,
  t,
}: {
  /** Absolute when APP_HOST is configured; falls back to the bare path. */
  scheduleUrl: string;
  /** Always the path — what the in-app "see it" link navigates to. */
  scheduleHref: string;
  title: string;
  seriesCount: number;
  t: StaffTranslator;
}) {
  return (
    // `mb-10`, the spine's own `gap-10` (`DaySpine`): the card is one more block in the column it
    // stands over, so it sits as far from the first station as the stations sit from each other.
    <section
      aria-labelledby="first-bookable-heading"
      // The stations' `lg` inset, on the bed they sit on.
      className={`mb-10 ${TONE_PANEL_LG_CLASS} border-success/30 bg-success/5`}
    >
      <h2 id="first-bookable-heading" className={SECTION_TITLE_CLASS}>
        {t("shopHome.firstBookable.heading")}
      </h2>
      <p className="mt-1 text-sm text-muted">
        {seriesCount > 1
          ? t("shopHome.firstBookable.bodySeries", { title, count: seriesCount })
          : t("shopHome.firstBookable.body", { title })}
      </p>
      <Copyable
        className="mt-4"
        value={scheduleUrl}
        label={t("shopHome.firstBookable.linkLabel")}
        copyLabel={t("shopHome.firstRun.scheduleCopy")}
        copiedLabel={t("words.did.copied")}
        failedLabel={t("shopHome.firstRun.scheduleCopyFailed")}
      />
      <p className="mt-5 flex h-5 items-center text-sm">
        <Link
          href={scheduleHref}
          className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
        >
          {t("shopHome.firstBookable.viewAsDiver")}
        </Link>
      </p>
    </section>
  );
}
