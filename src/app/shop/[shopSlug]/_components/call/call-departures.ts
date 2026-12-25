import type { DateInterestRow } from "@/db/bookings/interest-dates";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatCalendarDate, groupByLocalDay } from "@/lib/time/calendar-date";
import { formatShortDate, formatTime, formatTimeRange } from "@/lib/time/format";
import { seatsOnSale, spotsRemaining, type TripCapacity } from "@/lib/trips/trips";
import type { DeparturePickerDay } from "./DeparturePicker";
import type { CallDeparture } from "./TookACallFields";

type Wording = { locale: string; timeZone: string; t: StaffTranslator };
type Departure = TripCapacity &
  Parameters<typeof seatsOnSale>[0] & {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
  };

/** Who asked, how many of them, and what for. */
export function requestLines(row: DateInterestRow, t: StaffTranslator) {
  return {
    name: row.name ?? t("requests.anonymous"),
    diversLabel: t("requests.divers", { count: Math.max(1, row.partySize ?? 1) }),
    subject: row.courseTitle
      ? t("requests.aboutCourse", { course: row.courseTitle })
      : t("requests.aboutDive", { interest: row.interest ?? "" }),
  };
}

/** A departure's add band, with the request being booked carried along. */
export function addBandHref(shopSlug: string, tripId: string, requestId: string | undefined) {
  const query = new URLSearchParams({ add: "1" });
  if (requestId) query.set("request", requestId);
  return `${shopPath(shopSlug, "trips", tripId)}?${query.toString()}`;
}

/** The wait list is only for a full boat, so the call form offers only those. */
export function fullDepartures(
  trips: readonly Departure[],
  { locale, timeZone, t }: Wording,
): CallDeparture[] {
  return trips
    .filter((trip) => spotsRemaining(seatsOnSale(trip)) === 0)
    .map((trip) => ({
      id: trip.id,
      label: t("calls.departureFull", {
        title: trip.title,
        date: formatShortDate(trip.startsAt, locale, timeZone),
        time: formatTime(trip.startsAt, locale, timeZone),
      }),
    }));
}

/** The days, and the departures inside each. */
export function departurePickerDays(
  trips: readonly Departure[],
  {
    locale,
    timeZone,
    t,
    requestsByDay,
    bookingHref,
  }: Wording & {
    requestsByDay: ReadonlyMap<string, readonly unknown[]>;
    bookingHref: (tripId: string) => string;
  },
): DeparturePickerDay[] {
  return groupByLocalDay(trips, timeZone, (trip) => trip.startsAt).map((group) => {
    const requestCount = requestsByDay.get(group.day)?.length ?? 0;
    return {
      day: group.day,
      label: formatCalendarDate(group.day, locale),
      rows: group.items.map((trip) => ({
        id: trip.id,
        href: bookingHref(trip.id),
        title: trip.title,
        time: formatTimeRange(trip.startsAt, trip.endsAt, locale, timeZone),
        // Seats left, not "booked/capacity": the question at this moment is
        // whether this diver fits.
        seats: t("bookings.new.seatsLeft", { count: spotsRemaining(trip) }),
        ...(requestCount > 0
          ? { requests: t("bookings.new.requestsCount", { count: requestCount }) }
          : {}),
      })),
    };
  });
}
