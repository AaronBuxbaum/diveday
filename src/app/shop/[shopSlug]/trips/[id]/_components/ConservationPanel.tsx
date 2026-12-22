import { DisclosureRow as Disclosure } from "@/components/ui/disclosure";
import type { getTripConservationPanel } from "@/features/sites/conservation";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { ConservationActions } from "./ConservationActions";
import { ConservationForm } from "./ConservationForm";

const CONSERVATION_WORDS = [
  "trips.conservation",
  "trips.details.optionalHint",
  "words.busy.saving",
  "shared.undoToast",
] as const;

export function ConservationPanel({
  panel,
  tripId,
  t,
  locale,
  timeZone,
}: {
  panel: Awaited<ReturnType<typeof getTripConservationPanel>>;
  tripId: string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
}) {
  if (!panel) return null;
  return (
    <div className="space-y-4">
      <p className="max-w-prose text-sm text-muted">{t("trips.conservation.hint")}</p>
      <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={CONSERVATION_WORDS}>
        <ConservationActions tripId={tripId}>
          {panel.rows.length === 0 ? (
            <p className="text-sm text-muted">{t("trips.conservation.empty")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {panel.rows.map((row) => (
                <li key={row.id} className="space-y-2 py-4">
                  <p className="font-medium">
                    {t(`trips.conservation.kinds.${row.kind}`)} ·{" "}
                    {cachedFormatter("number", Intl.NumberFormat, locale, {
                      maximumFractionDigits: 2,
                    }).format(row.quantity)}
                    {row.location ? ` · ${row.location}` : ""}
                  </p>
                  {row.note ? <p className="text-sm">{row.note}</p> : null}
                  <p className="text-xs text-muted">
                    {t("trips.conservation.recorded", {
                      when: formatDateTimeTz(row.updatedAt, locale, timeZone),
                      zone: timeZone,
                    })}
                  </p>
                  {panel.editable ? (
                    <Disclosure
                      id={`conservation-${row.id}`}
                      heading={t("trips.conservation.edit")}
                    >
                      <ConservationForm key={row.revision} tripId={tripId} row={row} />
                    </Disclosure>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {panel.editable ? (
            <Disclosure id="conservation-add" heading={t("trips.conservation.add")}>
              <ConservationForm tripId={tripId} />
            </Disclosure>
          ) : (
            <p className="text-sm text-muted">{t("trips.conservation.afterReturn")}</p>
          )}
        </ConservationActions>
      </StaffIntlProvider>
    </div>
  );
}
