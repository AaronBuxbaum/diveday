import { FilterChips } from "@/components/ui/FilterChips";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import { DECLARABLE_CERTIFICATION_LEVELS } from "@/lib/certifications/dive-declaration";
import { ScheduleFilters } from "./ScheduleFilters";

type Lens = { id: string; slug: string; name: string };

/**
 * The filter form directly before the departure list, with the shop's lens chips inside it. The URL
 * carries the filters and the list re-renders server-side (ADR 20260812-javascript-is-required).
 */
export function ScheduleFilterBar({
  month,
  partySize,
  lenses,
  activeLens,
  lensHref,
  tripTypeFilter,
  hasSpaceFilter,
  canDiveFilter,
  hideAboveFilter,
  locale,
  timeZone,
  t,
}: {
  month: string | null;
  partySize: number | null;
  lenses: readonly Lens[];
  activeLens: Lens | undefined | null;
  lensHref: (slug: string | null) => string;
  tripTypeFilter: string | null;
  hasSpaceFilter: boolean;
  canDiveFilter: Parameters<typeof ScheduleFilters>[0]["canDiveFilter"];
  hideAboveFilter: boolean;
  locale: string;
  timeZone: string;
  t: DiverTranslator;
}) {
  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={timeZone}
      namespaces={["schedule.filters", "course.certificationLevels"]}
    >
      <ScheduleFilters
        partySize={partySize}
        month={month}
        lens={activeLens?.slug ?? null}
        tripTypeFilter={tripTypeFilter}
        hasSpaceFilter={hasSpaceFilter}
        canDiveFilter={canDiveFilter}
        hideAboveFilter={hideAboveFilter}
        canDiveLevels={DECLARABLE_CERTIFICATION_LEVELS}
        chips={
          lenses.length > 0 ? (
            <FilterChips
              label={t("schedule.lenses.railLabel")}
              chips={[
                {
                  key: "all",
                  href: lensHref(null),
                  active: !activeLens,
                  label: t("schedule.lenses.all"),
                },
                // The shop's own word, verbatim and untranslated.
                ...lenses.map((entry) => ({
                  key: entry.slug,
                  href: lensHref(entry.slug),
                  active: activeLens?.id === entry.id,
                  label: entry.name,
                })),
              ]}
            />
          ) : null
        }
      />
    </DiverIntlProvider>
  );
}
