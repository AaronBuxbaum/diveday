import { GroupLabel } from "@/components/ui/group-label";
import { LedgerRow } from "@/components/ui/ledger";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { ShopYearSummary } from "@/features/reports/shop-year";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";

const SITES_SHOWN = 5;

/** The year's most dived sites, and one line for the rest; nothing when no site was named. */
export function YearSites({
  year,
  shopSlug,
  t,
}: {
  year: ShopYearSummary;
  shopSlug: string;
  t: StaffTranslator;
}) {
  const shownSites = year.sites.slice(0, SITES_SHOWN);
  const restSites = year.sites.slice(SITES_SHOWN);
  const restDives = restSites.reduce((total, site) => total + site.times, 0);
  if (shownSites.length === 0) return null;
  return (
    <section aria-labelledby="year-sites">
      <GroupLabel
        as="h2"
        id="year-sites"
        meta={t("reports.year.sitesCount", { count: year.siteCount })}
      >
        {t("reports.year.sitesLabel")}
      </GroupLabel>
      <ul>
        {shownSites.map((site) => (
          <SiteRow key={site.siteId} site={site} shopSlug={shopSlug} t={t} />
        ))}
      </ul>
      {restSites.length > 0 ? (
        <p className="mt-3 text-sm text-muted sm:text-end tabular-nums">
          {t("reports.year.sitesRest", { count: restSites.length, dives: restDives })}
        </p>
      ) : null}
    </section>
  );
}

/** One site and the times the shop dived it, with the bar beside the number. */
function SiteRow({
  site,
  shopSlug,
  t,
}: {
  site: ShopYearSummary["sites"][number];
  shopSlug: string;
  t: StaffTranslator;
}) {
  const times = (
    <span className="flex items-center gap-3 text-sm text-muted tabular-nums">
      {t("reports.year.siteTimes", { count: site.times })}
      <ProgressBar
        aria-hidden="true"
        className="hidden h-[5px] w-24 shrink-0 lg:block"
        trackClassName="bg-surface-sunken"
        segments={[{ key: "times", fraction: site.share, className: "bg-primary" }]}
      />
    </span>
  );
  const name = <span className="font-medium">{site.name}</span>;
  return site.live ? (
    <LedgerRow
      stacked
      trailing={times}
      href={shopPath(shopSlug, "dive-sites", site.siteId)}
      linkLabel={site.name}
    >
      {name}
    </LedgerRow>
  ) : (
    <LedgerRow stacked trailing={times}>
      {name}
    </LedgerRow>
  );
}
