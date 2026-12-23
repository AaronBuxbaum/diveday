import { and, eq, ne } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, incidentReports, shops } from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications/index";
import { nowDate } from "@/lib/time/clock";
import { fixture } from "./incident-reports-test-fixtures";

/**
 * Shared set-up for the missing-diver alert and Found tests:
 * a real (not demo) shop's departure with a seat marked not back aboard
 * five minutes ago, so the alert pushes too.
 */
export const MARKED_AT = new Date(nowDate().getTime() - 5 * 60 * 1000);

/** A provider that records every notification, and fails when told to. */
export function recorder(status: "sent" | "failed" = "sent") {
  const sent: Notification[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      sent.push(notification);
      return status === "sent"
        ? { status: "sent", providerMessageId: `msg-${sent.length}` }
        : { status: "failed", retryable: false, errorCode: "test" };
    },
  };
  const kinds = (kind: string) => sent.filter((n) => n.kind === kind).length;
  return { sent, provider, kinds };
}

export type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Fixture evidence: observation is explicit, even when its source is live. */
export async function mark(
  db: AppDb,
  {
    shopId,
    f,
    bookingId,
    status,
    occurredAt,
    source = "live",
    observation = { observesPrevious: false },
  }: {
    shopId: string;
    f: Fixture;
    bookingId: string;
    status: "boarded" | "not_boarded";
    occurredAt: Date;
    source?: "live" | "offline";
    observation?: { observesPrevious: boolean };
  },
) {
  await seedRollCallEvidence(
    db,
    {
      shopId,
      tripId: f.trip.id,
      bookingId,
      recordedByPersonId: f.crew.id,
      status,
      checkpoint: "after_dive_1",
      source,
      occurredAt,
    },
    observation,
  );
}

/** The fixture's departure, its seat marked not back aboard. */
export async function missingSeat(db: AppDb, shopId: string, source: "live" | "offline" = "live") {
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shopId));
  const f = await fixture(db, shopId);
  await mark(db, {
    shopId,
    f,
    bookingId: f.seat.booking.id,
    status: "not_boarded",
    occurredAt: MARKED_AT,
    source,
  });
  const input = {
    shopId,
    tripId: f.trip.id,
    subject: { kind: "diver" as const, bookingId: f.seat.booking.id },
  };
  return { db, f, input };
}

/** Another seat on the fixture's departure. */
export async function secondSeat(db: AppDb, f: Fixture): Promise<string> {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, f.trip.id), ne(bookings.id, f.seat.booking.id)))
    .limit(1);
  if (!seat) throw new Error("expected a second seat on the departure");
  return seat.id;
}

export async function stateOf(db: AppDb, reportId: string) {
  const [row] = await db
    .select({
      kind: incidentReports.kind,
      status: incidentReports.status,
      raisedAt: incidentReports.missingAlertRaisedAt,
      raisedBy: incidentReports.missingAlertRaisedByPersonId,
      subjectRowId: incidentReports.missingSubjectRowId,
      sentAt: incidentReports.missingAlertSentAt,
      foundAt: incidentReports.missingFoundAt,
      foundBy: incidentReports.missingFoundByPersonId,
      allClearClaimedAt: incidentReports.missingAllClearClaimedAt,
      allClearAt: incidentReports.missingAllClearSentAt,
      deletedAt: incidentReports.deletedAt,
    })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  if (!row) throw new Error("report missing");
  return row;
}
