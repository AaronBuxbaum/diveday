import { trimmedOrNull } from "@/lib/platform/text";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { isTrueish, parseCardDate } from "./cards";
import { echoedCell, freeText } from "./cells";
import {
  importedPaymentDirection,
  importedPaymentHistoryDedupeKey,
  priorVisitDedupeKey,
} from "./payments";
import type {
  ImportIssue,
  PreparedBookingAfterToday,
  PreparedImportedPaymentHistory,
  PreparedVisit,
  PreparedWaiver,
  RowCells,
} from "./types";

/**
 * What one row's booking files as: a prior visit when its date is the shop's
 * today or earlier, a booking after today when it is later (listed in the
 * preview, written nowhere), or nothing with an issue when the date is
 * missing or unreadable. Issues are pushed onto the row's own list.
 */
function fileBooking(
  booking: {
    visitDateRaw: string | null;
    visitTitle: string | null;
    visitStatus: string | null;
    visitAmount: string | null;
    visitReference: string | null;
    namesAVisit: boolean;
  },
  {
    sourceLabel,
    today,
    issues,
  }: { sourceLabel: string | null; today: CalendarDate; issues: ImportIssue[] },
): { visit: PreparedVisit | null; bookingAfterToday: PreparedBookingAfterToday | null } {
  const { visitDateRaw, visitTitle, visitStatus, visitAmount, visitReference, namesAVisit } =
    booking;
  let visit: PreparedVisit | null = null;
  let bookingAfterToday: PreparedBookingAfterToday | null = null;
  if (visitDateRaw) {
    const parsed = parseCardDate(visitDateRaw);
    if (!parsed) {
      issues.push({
        level: "warning",
        code: "visit_date_unreadable",
        params: { value: echoedCell(visitDateRaw) },
      });
    } else if (parsed.date > today) {
      // Sold in the old system for a day that has not come: not a visit,
      // and not a seat here. Listed in the preview, written nowhere.
      bookingAfterToday = {
        bookedFor: parsed.date,
        title: visitTitle,
        sourceReference: visitReference,
      };
    } else {
      const visitedOn = parsed.date;
      visit = {
        visitedOn,
        title: visitTitle,
        statusLabel: visitStatus,
        amountLabel: visitAmount,
        sourceLabel,
        sourceReference: visitReference,
        dedupeKey: priorVisitDedupeKey({
          visitedOn,
          title: visitTitle,
          amountLabel: visitAmount,
          sourceReference: visitReference,
        }),
      };
      if (!visitReference) {
        issues.push({
          level: "info",
          code: "visit_no_reference",
        });
      }
    }
  } else if (namesAVisit) {
    issues.push({
      level: "warning",
      code: "visit_no_date",
    });
  }
  return { visit, bookingAfterToday };
}

/**
 * A row's claim of a prior waiver acceptance (ADR 20260724-import-waiver-acceptance):
 * a truthy `waiver_accepted` says the diver already accepted a waiver, and its
 * medical clearance, at the prior shop. A signed date is kept only when it is
 * a real calendar date; an unparseable one is dropped with a note rather than
 * silently misdating legal evidence. A date after the shop's today refuses the
 * claim outright: a dd/mm system's 3 December for 12 March
 * would otherwise stand until next December and outrank a referral the diver
 * gives meanwhile, and dating it today instead would invent a signature nobody
 * gave.
 */
export function waiverClaim(
  cell: RowCells,
  {
    today,
    sourceLabel,
    issues,
  }: { today: CalendarDate; sourceLabel: string | null; issues: ImportIssue[] },
): PreparedWaiver | null {
  if (!isTrueish(cell("waiver_accepted"))) return null;
  const signedAtRaw = trimmedOrNull(cell("waiver_signed_at"));
  let signedAt: string | null = null;
  if (signedAtRaw && isValidCalendarDate(signedAtRaw)) {
    if (signedAtRaw > today) {
      issues.push({
        level: "error",
        code: "waiver_date_future",
        params: { value: echoedCell(signedAtRaw) },
      });
      return null;
    }
    signedAt = signedAtRaw;
  } else if (signedAtRaw) {
    issues.push({
      level: "warning",
      code: "waiver_date_invalid",
      params: { value: echoedCell(signedAtRaw) },
    });
  }
  issues.push({ level: "info", code: "waiver_imported" });
  return {
    signedAt,
    sourceLabel,
    documentUrl: trimmedOrNull(cell("waiver_document_url")),
    medicalDocumentUrl: trimmedOrNull(cell("medical_document_url")),
  };
}

function paymentHistoryFrom(
  cell: RowCells,
  {
    visitDateRaw,
    visitTitle,
    visitStatus,
    visitAmount,
    visitReference,
    namesAVisit,
    sourceLabel,
    issues,
  }: {
    visitDateRaw: string | null;
    visitTitle: string | null;
    visitStatus: string | null;
    visitAmount: string | null;
    visitReference: string | null;
    namesAVisit: boolean;
    sourceLabel: string | null;
    issues: ImportIssue[];
  },
): PreparedImportedPaymentHistory | null {
  let paymentHistory: PreparedImportedPaymentHistory | null = null;
  const paymentDateRaw = trimmedOrNull(cell("payment_date"));
  const paymentStatus = freeText(trimmedOrNull(cell("payment_status"))) ?? visitStatus;
  const paymentAmount = freeText(trimmedOrNull(cell("payment_amount"))) ?? visitAmount;
  const paymentCurrency = freeText(trimmedOrNull(cell("payment_currency")));
  const paymentDirectionLabel = freeText(trimmedOrNull(cell("payment_direction")));
  const paymentReference = freeText(trimmedOrNull(cell("payment_reference")));
  const receiptReference = freeText(trimmedOrNull(cell("receipt_reference")));
  const receiptDocumentUrl = trimmedOrNull(cell("receipt_document_url"));
  const stripeReference = freeText(trimmedOrNull(cell("stripe_reference")));
  const direction = importedPaymentDirection({
    directionLabel: paymentDirectionLabel,
    statusLabel: paymentStatus,
    amountLabel: paymentAmount,
  });
  const namesFinancialEvidence = Boolean(
    paymentAmount ||
      paymentReference ||
      receiptReference ||
      receiptDocumentUrl ||
      stripeReference ||
      (paymentStatus && direction !== "unknown") ||
      paymentDirectionLabel,
  );
  if (namesFinancialEvidence) {
    const occurredOnRaw = paymentDateRaw ?? visitDateRaw;
    if (!occurredOnRaw) {
      // A generic booking row already has its own visit_no_date note. Avoid
      // showing that same missing input twice; an explicitly financial row
      // still gets the financial-history explanation it needs.
      if (!namesAVisit) {
        issues.push({ level: "warning", code: "payment_history_no_date" });
      }
    } else {
      const parsed = parseCardDate(occurredOnRaw);
      if (!parsed) {
        // Same courtesy for a shared booking date: the visit warning already
        // says it could not be read. A dedicated payment date gets its own
        // precise warning instead.
        if (occurredOnRaw !== visitDateRaw || !namesAVisit) {
          issues.push({
            level: "warning",
            code: "payment_history_date_unreadable",
            params: { value: echoedCell(occurredOnRaw) },
          });
        }
      } else {
        const occurredOn = parsed.date;
        paymentHistory = {
          occurredOn,
          direction,
          title: visitTitle,
          statusLabel: paymentStatus,
          amountLabel: paymentAmount,
          currencyLabel: paymentCurrency,
          paymentReference,
          receiptReference,
          receiptDocumentUrl,
          sourceLabel,
          sourceReference: visitReference,
          stripeReference,
          dedupeKey: importedPaymentHistoryDedupeKey({
            occurredOn,
            direction,
            title: visitTitle,
            statusLabel: paymentStatus,
            amountLabel: paymentAmount,
            paymentReference,
            receiptReference,
            receiptDocumentUrl,
            sourceReference: visitReference,
            stripeReference,
          }),
        };
      }
    }
  }
  return paymentHistory;
}

/** What one row's booking and money files as: a prior visit or a later booking, and any payment. */
export function rowHistory(
  cell: RowCells,
  {
    today,
    sourceLabel,
    issues,
  }: { today: CalendarDate; sourceLabel: string | null; issues: ImportIssue[] },
): {
  visit: PreparedVisit | null;
  bookingAfterToday: PreparedBookingAfterToday | null;
  paymentHistory: PreparedImportedPaymentHistory | null;
} {
  // A visit the diver made at the prior shop (ADR 20260725-import-prior-visits).
  // Kept only when the row carries a date we can actually read: a visit with
  // no date can't be placed on a timeline, and inventing one — today, the
  // import date, the middle of the file's range — would put a diver in the
  // water on a day nobody claimed. `parseCardDate` is reused deliberately, so
  // a shop's US-locale bookings export reads the same way its certification
  // export does rather than growing a second date dialect.
  const visitDateRaw = trimmedOrNull(cell("visit_date"));
  const visitTitle = freeText(trimmedOrNull(cell("visit_title")));
  const visitStatus = freeText(trimmedOrNull(cell("visit_status")));
  const visitAmount = freeText(trimmedOrNull(cell("visit_amount")));
  const visitReference = freeText(trimmedOrNull(cell("visit_reference")));
  const namesAVisit = Boolean(
    visitDateRaw || visitTitle || visitStatus || visitAmount || visitReference,
  );
  const { visit, bookingAfterToday } = fileBooking(
    { visitDateRaw, visitTitle, visitStatus, visitAmount, visitReference, namesAVisit },
    { sourceLabel, today, issues },
  );

  // Financial source evidence is deliberately built separately from the
  // prior visit above. A booking can remain a useful visit even where no
  // payment settled, and a receipt can be useful financial history even
  // where the old system had no usable booking record. The one safe fallback
  // is its booking date/title/status/amount, which lets a conventional sales
  // export contribute a clearly labelled, unverified source payment without
  // creating a local order.
  const paymentHistory = paymentHistoryFrom(cell, {
    visitDateRaw,
    visitTitle,
    visitStatus,
    visitAmount,
    visitReference,
    namesAVisit,
    sourceLabel,
    issues,
  });

  return { visit, bookingAfterToday, paymentHistory };
}
