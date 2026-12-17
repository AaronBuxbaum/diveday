import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import type { GearItemDetail } from "@/db/gear/gear";
import { gearServiceKindLabel } from "@/i18n/gear-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { ServiceLogDoor } from "./ServiceLogDoor";

/** The unit's clocks and the form that winds them. */
export function ServiceCard({
  item,
  clocks,
  history,
  t,
  locale,
  todayLocal,
  readOnly,
  formOpen,
}: {
  item: GearItemDetail["item"];
  clocks: GearItemDetail["clocks"];
  history: GearItemDetail["history"];
  t: StaffTranslator;
  locale: string;
  todayLocal: string;
  /**
   * The unit is deleted: the clocks and the paper trail stay — they are what the record is for —
   * and the form that winds them goes.
   */
  readOnly: boolean;
  /** A save or a refusal from this form landed back here — bring it back standing. */
  formOpen: boolean;
}) {
  return (
    <SectionCard id="service" padding="lg" title={t("gear.unit.service.title")}>
      {clocks.length > 0 ? (
        <ul className="mb-6 flex flex-col gap-1.5">
          {clocks.map((clock) => (
            <li key={clock.kind} className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium">{gearServiceKindLabel(t, clock.kind)}</span>
              <span className="text-muted">
                {clock.nextDueOn
                  ? t("gear.unit.service.clock", {
                      servicedOn: formatCalendarDate(clock.servicedOn, locale),
                      dueOn: formatCalendarDate(clock.nextDueOn, locale),
                    })
                  : t("gear.unit.service.clockNoDue", {
                      servicedOn: formatCalendarDate(clock.servicedOn, locale),
                    })}
              </span>
              {clock.nextDueDives ? (
                <span className="text-muted">
                  {t("gear.unit.service.diveClock", {
                    since: clock.divesSince ?? 0,
                    due: clock.nextDueDives,
                  })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : readOnly ? null : (
        <p className="mb-6 text-sm text-muted">{t("gear.unit.service.noClocks")}</p>
      )}

      {readOnly ? null : (
        <ServiceLogDoor item={item} t={t} todayLocal={todayLocal} formOpen={formOpen} />
      )}

      {history.length > 0 ? (
        // Open on a deleted unit: the history is the whole reason that record
        // is reachable, so folding it would hide what the reader came for.
        //
        // Its door is drawn as the log door above it is, caret and all: a
        // flex summary drops the browser's marker, and a bare label was the
        // one disclosure on the card that did not say it opened (K-302).
        <details open={readOnly} className="group mt-6 border-t border-border pt-4">
          <summary
            className={buttonClass({
              variant: "link",
              size: "sm",
              flush: true,
              className: "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden",
            })}
          >
            {t("gear.unit.history.title", { count: history.length })}
            <DisclosureCaret direction="down" className="group-open:rotate-180" />
          </summary>
          <ul className="mt-2 divide-y divide-border">
            {history.map((event) => (
              <li key={event.id} className="py-3 first:pt-0 last:pb-0">
                <p className="text-sm">
                  <span className="font-medium">{gearServiceKindLabel(t, event.kind)}</span>
                  <span className="text-muted">
                    {" · "}
                    {formatCalendarDate(event.servicedOn, locale)}
                  </span>
                  {event.nextDueOn ? (
                    <span className="text-muted">
                      {" · "}
                      {t("gear.unit.history.nextDue", {
                        dueOn: formatCalendarDate(event.nextDueOn, locale),
                      })}
                    </span>
                  ) : null}
                </p>
                {event.note ? <p className="mt-0.5 text-sm text-muted">{event.note}</p> : null}
                {event.recordedByName ? (
                  <p className="mt-0.5 text-xs text-muted">
                    {t("gear.unit.history.recordedBy", { name: event.recordedByName })}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </SectionCard>
  );
}
