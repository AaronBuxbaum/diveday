import { and, count, eq, gt, inArray, isNull, lte, notExists, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendNotification, sendUnderClaim } from "@/db/messages/notifications";
import {
  activityEvents,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { staffLogins } from "@/features/messages/desk-pings";
import { isAmong } from "@/lib/accounts/authz";
import {
  type NotificationDelivery,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { SHOP_TICK_INTERVAL_MS } from "@/lib/time/cron-schedule";

/**
 * Tell the desk when a seat sells (glossary "Seat-sold alert"): one email per owner and manager, counts by departure, nothing about buyers.
 * - Only seats divers bought; staff-placed seats are not news. Counts seats still holding.
 * - Exactly once: a compare-and-set on `seat_sold_alerted_through`; a pass whose every send failed gives it back. Reaches back at most {@link LOOK_BACK_MS}.
 * - No sale, no email; demo shops never mailed. Each recipient may opt out (`seat_sold_email`, null means on).
 */
const LOOK_BACK_MS = DAY_MS;
const SHOWN_DEPARTURES = 40;

const STAFF_SEATED_CODES = ["seat_added", "rider_added_at_dock", "seat_moved_here"] as const;

export type SeatSoldSummary = { shops: number; sent: number; failed: number; seats: number };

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
            .select({ one: activityEvents.id })
            .from(activityEvents)

            .where(
              and(
                eq(activityEvents.shopId, shopId),
                eq(activityEvents.bookingId, bookings.id),
                inArray(activityEvents.code, [...STAFF_SEATED_CODES]),
              ),
            ),
        ),
      ),
    )
    .groupBy(tripsWithDeleted.id, tripsWithDeleted.title, tripsWithDeleted.startsAt)
    .orderBy(tripsWithDeleted.startsAt, tripsWithDeleted.title, tripsWithDeleted.id);
}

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

/** Null when they are not sent it, by role or the shop's switch. */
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
  if (!person || !isAmong(person.roles, "seatSold")) return null;
  const [row] = await db
    .select({ choice: userAccounts.seatSoldEmail })
    .from(userAccounts)
    .where(eq(userAccounts.personId, input.personId))
    .limit(1);
  const choice = row?.choice ?? null;
  return { wanted: seatSoldEmailWanted(choice), isDefault: choice === null };
}

/** Only ever their own row. */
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
  input: { now?: Date; origin?: string; provider?: NotificationProvider } = {},
): Promise<SeatSoldSummary> {
  const now = input.now ?? nowDate();
  const summary: SeatSoldSummary = { shops: 0, sent: 0, failed: 0, seats: 0 };
  const { origin = publicAppUrl() } = input;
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
    const since = shop.cursor ?? new Date(now.getTime() - SHOP_TICK_INTERVAL_MS);
    const sold = await seatsSoldBetween(db, shop.id, since > floor ? since : floor, now);
    const seats = sold.reduce((sum, row) => sum + Number(row.seats), 0);
    if (seats === 0) continue;

    const declined = await seatSoldDeclined(db, shop.id);
    const recipients = (await staffLogins(db, shop.id)).filter(
      (person) => isAmong(person.roles, "seatSold") && !declined.has(person.personId),
    );
    const shown = sold.slice(0, SHOWN_DEPARTURES);
    const moreSeats = sold.slice(SHOWN_DEPARTURES).reduce((sum, row) => sum + Number(row.seats), 0);
    let sent = 0;
    let failed = 0;
    const giveBack = () =>
      db
        .update(shops)
        .set({ seatSoldAlertedThrough: shop.cursor })
        .where(and(eq(shops.id, shop.id), eq(shops.seatSoldAlertedThrough, now)));
    const tellAll = async (noteDelivery: (delivery: NotificationDelivery) => void) => {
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
        noteDelivery(delivery);
        if (delivery.status === "sent") sent += 1;
        else failed += 1;
      }
    };
    if (recipients.length > 0) await sendUnderClaim(giveBack, tellAll);
    summary.shops += 1;
    summary.sent += sent;
    summary.failed += failed;
    summary.seats += seats;
    log("seat_sold_alerts.sent", "info", { shopId: shop.id, seats, sent, failed });
  }
  return summary;
}
