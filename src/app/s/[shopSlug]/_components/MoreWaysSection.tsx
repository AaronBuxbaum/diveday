import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import { MoreWaysRows } from "./MoreWaysRows";
import { SECTION_GAP } from "./shop-main";

export function MoreWaysSection({
  shop,
  shopSlug,
  quiet,
  promotedAsk,
  everHadDeparture,
  locale,
  tz,
  t,
}: {
  shop: NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
  shopSlug: string;
  quiet: boolean;
  promotedAsk: boolean;
  everHadDeparture: boolean;
  locale: string;
  tz: string;
  t: DiverTranslator;
}) {
  /* **The three asks under the board, as one object**, ordered by how close each
      is to the schedule just read: a date that is not on the board, a seat that
      goes cheap, then the link to a booking already made. */
  if (!(everHadDeparture || (!quiet && shop.dateRequestsEnabled))) return null;
  return (
    <section aria-labelledby="more-ways-heading" className={SECTION_GAP}>
      <h2 id="more-ways-heading" className={`font-brand-display ${SECTION_TITLE_CLASS}`}>
        {t("schedule.moreWaysHeading")}
      </h2>
      <DiverIntlProvider
        locale={locale}
        timeZone={tz}
        // `course` is where the diver-facing certification-level words live
        // (`DIVER_CERTIFICATION_LEVEL_KEYS`), shared with the public course
        // pages — `DiveDeclarationFields` inside the deal-list form reads them.
        namespaces={["lastMinute", "findMyBooking", "inquiry", "common", "course"]}
      >
        <MoreWaysRows
          shopSlug={shopSlug}
          quiet={quiet}
          promotedAsk={promotedAsk}
          switches={shop}
          everHadDeparture={everHadDeparture}
          t={t}
        />
      </DiverIntlProvider>
    </section>
  );
}
