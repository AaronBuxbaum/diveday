import type { ComponentProps } from "react";
import type { DateInterestRow } from "@/db/bookings/interest-dates";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { addDepartureHref } from "@/lib/bookings/date-requests";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { setRequestOutcomeAction } from "../actions";
import { type RequestAdviceLine, RequestDayGroup } from "./RequestDayGroup";
import { RequestDayPlan } from "./RequestDayPlan";
import { RequestLedgerRow, type RequestReply } from "./RequestLedgerRow";
import { RequestReferenceRow } from "./RequestReferenceRow";
import type { RequestDay } from "./request-day-advice";

type PlanProps = ComponentProps<typeof RequestDayPlan>;

/** One date divers asked for: the planner's advice, the day's plan, and who asked. */
export function RequestDaySection({
  group,
  advice,
  estimatedDivers,
  openDepartureLabel,
  departures,
  crewAwayCountByTrip,
  crewEnabled,
  replyFor,
  shopName,
  shopSlug,
  locale,
  timezone,
  t,
}: {
  group: RequestDay;
  advice: readonly RequestAdviceLine[];
  estimatedDivers: number;
  /** Left out for a reader who may not create a departure. */
  openDepartureLabel: string | undefined;
  departures: PlanProps["departures"];
  crewAwayCountByTrip: PlanProps["crewAwayCountByTrip"];
  crewEnabled: boolean;
  replyFor: (request: DateInterestRow) => RequestReply | undefined;
  shopName: string;
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  // Offered on every day, "On the board" or not: a busy day can still want a second boat
  // for the people who asked.
  const openDeparture = openDepartureLabel
    ? {
        href: addDepartureHref(
          shopSlug,
          group.date,
          group.entries.map(({ request }) => request.id),
        ),
        label: openDepartureLabel,
      }
    : undefined;
  return (
    <RequestDayGroup
      id={`date-${group.date}`}
      label={t("requests.group.day", {
        date: formatCalendarDate(group.date, locale),
        groups: group.groupCount,
        divers: estimatedDivers,
      })}
      advice={advice}
      planning={
        <RequestDayPlan
          date={group.date}
          entries={group.entries}
          departures={departures}
          shopSlug={shopSlug}
          locale={locale}
          timezone={timezone}
          crewEnabled={crewEnabled}
          crewAwayCountByTrip={crewAwayCountByTrip}
          t={t}
        />
      }
    >
      {group.entries.map((entry) =>
        // The full record belongs to one group — the first date this request named.
        entry.match === "preferred" || entry.homeDate === group.date ? (
          <RequestLedgerRow
            key={`${group.date}-${entry.request.id}`}
            request={entry.request}
            locale={locale}
            timezone={timezone}
            shopSlug={shopSlug}
            shopName={shopName}
            markDoneAction={setRequestOutcomeAction}
            openDeparture={openDeparture}
            reply={replyFor(entry.request)}
            t={t}
          />
        ) : (
          <RequestReferenceRow
            key={`${group.date}-${entry.request.id}`}
            request={entry.request}
            match={entry.match}
            homeDate={entry.homeDate}
            locale={locale}
            openDeparture={openDeparture}
            t={t}
          />
        ),
      )}
    </RequestDayGroup>
  );
}
