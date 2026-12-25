import Link from "next/link";
import { notFound } from "next/navigation";
import { bindFormDraft, draftForForm } from "@/app/actions/form-draft-props";
import {
  type BookingRequestCardItem,
  BookingRequestContext,
  RelevantBookingRequests,
} from "@/components/seat-diver/BookingRequestCards";
import { buttonClass } from "@/components/ui/button";
import type { NoticeTone } from "@/components/ui/tone";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { DiveDaySession } from "@/db/accounts/auth";
import type { AppDb } from "@/db/client";
import { getNewBookingPage } from "@/features/bookings/new-booking-page";
import { departurePickerWindow } from "@/features/trips/departure-picker-window";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { dateRequestsByDay } from "@/lib/bookings/date-requests";
import { callPanelHref, isCallOutcome } from "@/lib/messages/took-a-call";
import { STAFF_DESTINATION_LABEL_KEYS } from "@/lib/platform/staff-destinations";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { addBandHref, departurePickerDays, fullDepartures, requestLines } from "./call-departures";
import { DepartureWindowSection } from "./DepartureWindowSection";
import { TookACallForm } from "./TookACallForm";

/** The `?notice=` the call form can come back with, from `../../call-actions.ts`. */
const CALL_NOTICES: Record<string, { tone: NoticeTone; key: StaffMessageKey }> = {
  "call-invalid": { tone: "danger", key: "calls.notice.invalid" },
  "call-name": { tone: "danger", key: "calls.notice.name" },
  "call-reply": { tone: "danger", key: "calls.notice.reply" },
  "call-email": { tone: "danger", key: "calls.notice.email" },
  "call-departure": { tone: "danger", key: "calls.notice.departure" },
  "call-interest": { tone: "danger", key: "calls.notice.interest" },
  "call-waitlist-off": { tone: "warning", key: "calls.notice.waitlistOff" },
};

/** What the shop home's URL says about the panel (`?call=1`). */
export type CallPanelSearch = {
  page?: string;
  request?: string;
  notice?: string;
  outcome?: string;
  from?: string;
};

/**
 * **"Add a booking" when no departure is known**: the shop home's panel, opened by `?call=1`
 * (`callPanelHref`). It keeps a draft as it is typed (ADR 20260906-before-you-ask, decision 3),
 * which is what a call interrupted mid-sentence needs.
 */
export async function CallPanel({
  db,
  shop,
  user,
  shopSlug,
  locale,
  t,
  search,
}: {
  db: AppDb;
  shop: { id: string; timezone: string; waitlistEnabled: boolean };
  user: DiveDaySession["user"];
  shopSlug: string;
  locale: string;
  t: StaffTranslator;
  search: CallPanelSearch;
}) {
  const { page, request, notice, outcome, from } = search;
  const draftBinding = bindFormDraft(user);
  const requestId = request ? uuidParam(request) : null;
  // A `?request=` this shop does not have is a 404, as on the departure's
  // band: never a picker that quietly drops what the caller asked for.
  if (request && !requestId) notFound();
  // Today and tomorrow unless the staffer asked for another day: the departures in that window,
  // paged only if a window ever holds more than a page.
  const pickerWindow = departurePickerWindow({ now: nowDate(), timeZone: shop.timezone, from });

  // A non-numeric or missing `?page=` reads as page 1; the query clamps it into range so a
  // bookmarked page past the end lands on the last real one.
  const {
    tripPage,
    trips,
    callDraft,
    upcoming,
    nextOpen,
    tripDates,
    selectedRequest,
    relevantRows,
  } = await getNewBookingPage(db, shop, user.personId, {
    page: Number.parseInt(page ?? "", 10),
    window: pickerWindow,
    requestId,
  });
  const callNotice = noticeFromParam(notice, CALL_NOTICES);
  if (requestId && !selectedRequest) notFound();
  const { byDay: relevantRequestsByDate, firstDayById: relevantDateById } = dateRequestsByDay(
    relevantRows,
    tripDates,
  );
  const relevantRequestItems = relevantRows.flatMap((row): BookingRequestCardItem[] => {
    const date = relevantDateById.get(row.id);
    if (!date) return [];
    return [
      {
        id: row.id,
        ...requestLines(row, t),
        dateLabel: formatCalendarDate(date, locale),
        href: callPanelHref(shopSlug, { request: row.id }),
      },
    ];
  });
  const wording = { locale, timeZone: shop.timezone, t };
  const pickerDays = departurePickerDays(trips, {
    ...wording,
    requestsByDay: relevantRequestsByDate,
    bookingHref: (tripId) => addBandHref(shopSlug, tripId, selectedRequest?.id),
  });

  return (
    // Not a card: what it holds are cards and a ledger, and a card around
    // cards is a box drawn twice.
    <section id="call-panel" aria-labelledby="call-panel-title" className="scroll-mt-24">
      <div className="flex items-center justify-between gap-3">
        <h2 id="call-panel-title" className={SECTION_TITLE_CLASS}>
          {t(STAFF_DESTINATION_LABEL_KEYS.addBooking)}
        </h2>
        <Link href={shopPath(shopSlug)} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("shared.commandPalette.close")}
        </Link>
      </div>
      {selectedRequest ? (
        <BookingRequestContext
          className="mt-6"
          title={t("bookings.new.fromRequest")}
          {...requestLines(selectedRequest, t)}
          sourceHref={`/shop/${shopSlug}/requests`}
          sourceLabel={t("bookings.new.viewRequests")}
          personHref={
            selectedRequest.personId
              ? `/shop/${shopSlug}/divers/${selectedRequest.personId}`
              : undefined
          }
          personLabel={selectedRequest.personId ? t("requests.viewDiver") : undefined}
        />
      ) : null}

      <RelevantBookingRequests
        className="mt-6"
        title={t("bookings.new.relevantRequests")}
        openLabel={t("bookings.new.bookFromRequest")}
        items={relevantRequestItems}
      />

      <DepartureWindowSection
        shopSlug={shopSlug}
        pickerWindow={pickerWindow}
        requestId={selectedRequest?.id ?? null}
        days={pickerDays}
        tripPage={tripPage}
        nextOpenDay={nextOpen ? calendarDateInTimezone(nextOpen.startsAt, shop.timezone) : null}
        boardHref={shopPath(shopSlug, "schedule", "board")}
        locale={locale}
        t={t}
      />

      <TookACallForm
        shop={shop}
        draftBinding={draftBinding}
        draft={draftForForm(callDraft, locale, shop.timezone)}
        open={callNotice !== undefined || callDraft !== null}
        notice={callNotice}
        departures={fullDepartures(upcoming.trips, wording)}
        defaultOutcome={isCallOutcome(outcome) ? outcome : null}
        locale={locale}
        t={t}
      />
    </section>
  );
}
