import { and, count, eq, gt, inArray, isNull, lte, notExists, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import {
  activityEventsAllAudiences,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { staffLogins } from "@/features/messages/desk-pings";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";

/**
 * **Tell the desk when a seat sells** (glossary "Seat-sold alert"): the hourly scan's half. For
 * each shop that switched the Features
 * row on (`shops.seat_sold_alerts_enabled`, off for a new shop), one email to
 * each owner and manager with the seats sold since the last pass, counted by
 * departure and nothing about who bought them.
 *
 * - **A seat the diver bought.** A seat a staffer put on the boat (the trail's
 *   `seat_added`, `rider_added_at_dock`,
 *   `seat_moved_here`) is not news to the desk. A cancelled seat is not a
 *   sale, so the pass counts seats that hold at the moment it runs.
 * - **Exactly once.** `shops.seat_sold_alerted_through` is the cursor: the
 *   pass takes it with a compare-and-set before it reads, so two passes cannot
 *   send the same batch, and a pass whose every send failed gives it back. It
 *   reaches back at most {@link LOOK_BACK_MS}, so a shop that switches the row
 *   on after weeks off is not told about weeks.
 * - **Quiet is silent.** No seat sold, no email. A demo shop's staff addresses
 *   are anybody's and are never mailed.
 * - **Each recipient may turn it down** on their own email settings
 *   (`user_accounts.seat_sold_email`); never answering means on.
 */
const HOUR_MS = 60 * 60 * 1000;
const LOOK_BACK_MS = 3 * HOUR_MS;
const SHOWN_DEPARTURES = 40;

const STAFF_SEATED_CODES = ["seat_added", "rider_added_at_dock", "seat_moved_here"] as const;

export type SeatSoldSummary = { shops: number; sent: number; failed: number; seats: number };

/** The departures that sold seats in `(since, through]`, soonest first. */
async function seatsSoldBetween(db: AppDb, shopId: string, since: Date, through: Date) {
  return db
    .select({
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      seats: count(bookings.id),
    })
    .from(bookings)
    .innerJoin(
      tripsWithDeleted,
      and(eq(tripsWithDeleted.id, bookings.tripId), isNull(tripsWithDeleted.deletedAt)),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        eq(bookings.status, "booked"),
        eq(tripsWithDeleted.status, "scheduled"),
        gt(bookings.createdAt, since),
        lte(bookings.createdAt, through),
        notRehearsal(tripsWithDeleted),
        notExists(
          db
            .select({ one: activityEventsAllAudiences.id })
            .from(activityEventsAllAudiences)

            .where(
              and(
                eq(activityEventsAllAudiences.shopId, shopId),
                eq(activityEventsAllAudiences.bookingId, bookings.id),
                inArray(activityEventsAllAudiences.code, [...STAFF_SEATED_CODES]),
              ),
            ),
        ),
      ),
    )
    .groupBy(tripsWithDeleted.id, tripsWithDeleted.title, tripsWithDeleted.startsAt)
    .orderBy(tripsWithDeleted.startsAt, tripsWithDeleted.title, tripsWithDeleted.id);
}

/** Owners and managers are sent the seat-sold email; nobody else. */
function seatSoldRecipient(roles: readonly string[]): boolean {
  return roles.includes("owner") || roles.includes("manager");
}

/** A recipient's answer: never answering means on. */
function seatSoldEmailWanted(choice: boolean | null): boolean {
  return choice ?? true;
}

async function seatSoldDeclined(db: DbExecutor, shopId: string): Promise<Set<string>> {
  const rows = await db
    .select({ personId: userAccounts.personId })
    .from(userAccounts)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, userAccounts.personId))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(userAccounts.seatSoldEmail, false)));
  return new Set(rows.map((row) => row.personId));
}

/**
 * This person's answer, for their email settings: null when they are not sent
 * the email, either because of their role or because the shop has it switched off.
 */
export async function readSeatSoldEmailChoice(
  db: DbExecutor,
  input: { shopId: string; personId: string },
): Promise<{ wanted: boolean; isDefault: boolean } | null> {
  const [shop] = await db
    .select({ on: shops.seatSoldAlertsEnabled })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .limit(1);
  if (!shop?.on) return null;
  const person = (await staffLogins(db, input.shopId)).find(
    (login) => login.personId === input.personId,
  );
  if (!person || !seatSoldRecipient(person.roles)) return null;
  const [row] = await db
    .select({ choice: userAccounts.seatSoldEmail })
    .from(userAccounts)
    .where(eq(userAccounts.personId, input.personId))
    .limit(1);
  const choice = row?.choice ?? null;
  return { wanted: seatSoldEmailWanted(choice), isDefault: choice === null };
}

/** Records this staffer's own answer. Only ever their own row: the caller passes the session. */
export async function setSeatSoldEmailChoice(
  db: DbExecutor,
  input: { shopId: string; personId: string; wanted: boolean },
): Promise<boolean> {
  const updated = await db
    .update(userAccounts)
    .set({ seatSoldEmail: input.wanted })
    .where(
      and(
        eq(userAccounts.personId, input.personId),
        sql`exists (select 1 from ${includingRemoved(peopleWithRemoved)} where ${peopleWithRemoved.id} = ${userAccounts.personId} and ${peopleWithRemoved.shopId} = ${input.shopId})`,
      ),
    )
    .returning({ id: userAccounts.id });
  return updated.length > 0;
}

export async function sendSeatSoldAlerts(
  db: AppDb,
  input: { now?: Date; origin?: string | null; provider?: NotificationProvider } = {},
): Promise<SeatSoldSummary> {
  const now = input.now ?? nowDate();
  const summary: SeatSoldSummary = { shops: 0, sent: 0, failed: 0, seats: 0 };
  const origin = input.origin === undefined ? publicAppUrl() : input.origin;
  if (!origin) return summary;
  const candidates = await db
    .select({
      id: shops.id,
      slug: shops.slug,
      name: shops.name,
      timezone: shops.timezone,
      defaultLocale: shops.defaultLocale,
      cursor: shops.seatSoldAlertedThrough,
    })
    .from(shops)
    .where(and(eq(shops.seatSoldAlertsEnabled, true), eq(shops.isDemo, false)));

  for (const shop of candidates) {
    // The pass's claim: only one pass may move the cursor off the value it read.
    const claimed = await db
      .update(shops)
      .set({ seatSoldAlertedThrough: now })
      .where(
        and(
          eq(shops.id, shop.id),
          shop.cursor
            ? eq(shops.seatSoldAlertedThrough, shop.cursor)
            : isNull(shops.seatSoldAlertedThrough),
        ),
      )
      .returning({ id: shops.id });
    if (claimed.length === 0) continue;

    const floor = new Date(now.getTime() - LOOK_BACK_MS);
    const since = shop.cursor ?? new Date(now.getTime() - HOUR_MS);
    const sold = await seatsSoldBetween(db, shop.id, since > floor ? since : floor, now);
    const seats = sold.reduce((sum, row) => sum + Number(row.seats), 0);
    if (seats === 0) continue;

    const declined = await seatSoldDeclined(db, shop.id);
    const recipients = (await staffLogins(db, shop.id)).filter(
      (person) => seatSoldRecipient(person.roles) && !declined.has(person.personId),
    );
    const shown = sold.slice(0, SHOWN_DEPARTURES);
    const moreSeats = sold.slice(SHOWN_DEPARTURES).reduce((sum, row) => sum + Number(row.seats), 0);
    let sent = 0;
    let failed = 0;
    for (const person of recipients) {
      const delivery = await sendNotification(
        db,
        {
          kind: "seat_sold_digest",
          shopId: shop.id,
          personId: person.personId,
          to: person.email,
          locale: recipientLocale(person.locale, shop.defaultLocale),
          recipientName: person.fullName,
          shopName: shop.name,
          timezone: shop.timezone,
          departures: shown.map((row) => ({
            title: row.title,
            startsAt: row.startsAt,
            seats: Number(row.seats),
          })),
          moreSeats,
          boardUrl: `${origin}${shopPath(shop.slug, "schedule")}`,
          settingsUrl: `${origin}${shopPath(shop.slug, "me", "email")}`,
          throughAt: now,
        },
        input.provider,
      );
      if (delivery.status === "sent") sent += 1;
      else failed += 1;
    }
    // Nobody got it: give the batch back so the next pass tries the same seats.
    if (sent === 0 && failed > 0) {
      await db
        .update(shops)
        .set({ seatSoldAlertedThrough: shop.cursor })
        .where(and(eq(shops.id, shop.id), eq(shops.seatSoldAlertedThrough, now)));
    }
    summary.shops += 1;
    summary.sent += sent;
    summary.failed += failed;
    summary.seats += seats;
    // Ids and counts only: never an address, a name, or a departure's words.
    log("seat_sold_alerts.sent", "info", { shopId: shop.id, seats, sent, failed });
  }
  return summary;
}
