import {
  and,
  asc,
  count,
  desc,
  eq,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { notificationProviderForDb, sendNotification } from "@/db/messages/notifications";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import type { LostItemStatus } from "@/db/schema";
import { bookings, type LostItem, lostItems, people, shops, trips } from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import type { MessageChannel } from "@/lib/messages/channels";
import {
  type CourtesyProvider,
  lostItemText,
  type NotificationProvider,
  recipientLocale,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { containsLink } from "@/lib/trips/departure-notes";

/**
 * Lost and found: what the crew finds aboard, optionally tied to a seat, listed until it goes home or is
 * discarded. A booking from a form is accepted only on that departure of that shop.
 */

const LOST_ITEM_DESCRIPTION_MAX = 120;

export type LostItemDescriptionProblem = "empty" | "too_long" | "link";

/** The description is quoted to the diver, so it is held to what that message may carry. */
export function lostItemDescriptionProblem(raw: string): LostItemDescriptionProblem | null {
  const description = raw.replace(/\s+/g, " ").trim();
  if (description.length === 0) return "empty";
  if (description.length > LOST_ITEM_DESCRIPTION_MAX) return "too_long";
  if (containsLink(description)) return "link";
  return null;
}

export type RecordLostItemOutcome =
  | { ok: true; item: LostItem }
  | { ok: false; reason: LostItemDescriptionProblem | "not_found" | "seat_not_on_trip" };

export async function recordLostItem(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    description: string;
    bookingId?: string | null;
    actorPersonId: string | null;
  },
): Promise<RecordLostItemOutcome> {
  const problem = lostItemDescriptionProblem(input.description);
  if (problem) return { ok: false, reason: problem };
  // Switched off, nothing new is recorded.
  const [trip] = await db
    .select({ id: trips.id })
    .from(trips)
    .innerJoin(shops, and(eq(shops.id, trips.shopId), eq(shops.lostFoundEnabled, true)))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!trip) return { ok: false, reason: "not_found" };

  let personId: string | null = null;
  if (input.bookingId) {
    const [seat] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.tripId, trip.id),
        ),
      )
      .limit(1);
    if (!seat) return { ok: false, reason: "seat_not_on_trip" };
    personId = seat.personId;
  }

  const [item] = await db
    .insert(lostItems)
    .values({
      shopId: input.shopId,
      tripId: trip.id,
      bookingId: personId ? (input.bookingId ?? null) : null,
      personId,
      description: input.description.replace(/\s+/g, " ").trim(),
      recordedByPersonId: input.actorPersonId,
    })
    .returning();
  if (!item) throw new Error("lost item was not written");
  return { ok: true, item };
}

export type LostItemResolution = LostItemStatus;

export async function setLostItemStatus(
  db: DbExecutor,
  input: {
    shopId: string;
    itemId: string;
    status: LostItemResolution;
    actorPersonId: string | null;
  },
): Promise<boolean> {
  const now = nowDate();
  const resolved = input.status !== "open";
  const rows = await db
    .update(lostItems)
    .set({
      status: input.status,
      resolvedAt: resolved ? now : null,
      resolvedByPersonId: resolved ? input.actorPersonId : null,
      updatedAt: now,
    })
    .where(and(eq(lostItems.id, input.itemId), eq(lostItems.shopId, input.shopId)))
    .returning({ id: lostItems.id });
  return rows.length > 0;
}

export type TellLostItemProviders = {
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  whatsAppProviders?: Map<string, CourtesyProvider>;
};

export type TellLostItemOutcome =
  | { ok: true; channel: MessageChannel }
  | {
      ok: false;
      reason: "not_found" | "not_open" | "no_owner" | "already_told" | "no_contact" | "failed";
    };

/** Once per item: an open list is never a way to message a diver twice. */
export async function tellLostItemOwner(
  db: AppDb,
  input: { shopId: string; itemId: string },
  providers: TellLostItemProviders = {},
): Promise<TellLostItemOutcome> {
  const [row] = await db
    .select({ item: lostItems, trip: getViewSelectedFields(trips), shop: shops })
    .from(lostItems)
    .innerJoin(
      trips,
      and(eq(trips.id, lostItems.tripId), eq(trips.shopId, input.shopId), notRehearsal(trips)),
    )
    .innerJoin(shops, eq(shops.id, lostItems.shopId))
    .where(and(eq(lostItems.id, input.itemId), eq(lostItems.shopId, input.shopId)))
    .limit(1);
  if (!row?.shop.lostFoundEnabled) return { ok: false, reason: "not_found" };
  const { item, trip, shop } = row;
  if (item.status !== "open") return { ok: false, reason: "not_open" };
  if (!item.personId) return { ok: false, reason: "no_owner" };
  if (item.toldAt) return { ok: false, reason: "already_told" };
  const [person] = await db
    .select()
    .from(people)
    .where(and(eq(people.id, item.personId), eq(people.shopId, shop.id)))
    .limit(1);
  if (!person) return { ok: false, reason: "no_owner" };

  const phone = person.email ? null : smsRecipient(person.phone);
  if (!person.email && !phone) return { ok: false, reason: "no_contact" };

  // Claim before sending: of two racing taps, one sends.
  const toldAt = nowDate();
  const [claim] = await db
    .update(lostItems)
    .set({ toldAt, updatedAt: toldAt })
    .where(
      and(
        eq(lostItems.id, item.id),
        eq(lostItems.shopId, shop.id),
        eq(lostItems.status, "open"),
        isNull(lostItems.toldAt),
      ),
    )
    .returning({ id: lostItems.id });
  if (!claim) return { ok: false, reason: "already_told" };
  // A message that did not go gives the claim back.
  const release = async (): Promise<TellLostItemOutcome> => {
    await db
      .update(lostItems)
      .set({ toldAt: null, toldChannel: null })
      .where(and(eq(lostItems.id, item.id), eq(lostItems.shopId, shop.id)));
    return { ok: false, reason: "failed" };
  };

  const locale = recipientLocale(person.locale, shop.defaultLocale);
  let channel: MessageChannel;
  try {
    if (person.email) {
      const delivery = await sendNotification(
        db,
        {
          kind: "lost_item_found",
          itemId: item.id,
          shopId: shop.id,
          to: person.email,
          locale,
          diverName: person.fullName,
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          timezone: shop.timezone,
          description: item.description,
          toldAt,
        },
        notificationProviderForDb(providers.emailProvider),
      );
      if (delivery.status !== "sent") return await release();
      channel = "email";
    } else if (phone) {
      const senders =
        providers.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [shop.id]));
      const sms = stopListedSmsProvider(db, providers.smsProvider ?? smsProviderFromEnvironment());
      const sent = await sendCourtesyMessage(
        {
          to: phone,
          body: lostItemText({
            locale,
            shopName: shop.name,
            tripTitle: trip.title,
            description: item.description,
          }),
          locale,
          shopName: shop.name,
        },
        { sms, whatsapp: senders.get(shop.id) ?? null },
      );
      if (sent.delivery.status !== "sent") return await release();
      channel = sent.channel;
    } else {
      return await release();
    }
  } catch (error) {
    await release();
    throw error;
  }

  await db
    .update(lostItems)
    .set({ toldChannel: channel })
    .where(and(eq(lostItems.id, item.id), eq(lostItems.shopId, shop.id)));
  return { ok: true, channel };
}

const owner = alias(people, "lost_item_owner");

const itemColumns = {
  id: lostItems.id,
  tripId: lostItems.tripId,
  bookingId: lostItems.bookingId,
  description: lostItems.description,
  status: lostItems.status,
  toldAt: lostItems.toldAt,
  toldChannel: lostItems.toldChannel,
  createdAt: lostItems.createdAt,
  ownerName: owner.fullName,
};

export async function listTripLostItems(db: DbExecutor, shopId: string, tripId: string) {
  return db
    .select(itemColumns)
    .from(lostItems)
    .leftJoin(owner, eq(owner.id, lostItems.personId))
    .where(and(eq(lostItems.shopId, shopId), eq(lostItems.tripId, tripId)))
    .orderBy(desc(lostItems.createdAt), asc(lostItems.description), asc(lostItems.id));
}

export async function listOpenLostItems(db: DbExecutor, shopId: string) {
  return db
    .select({ ...itemColumns, tripTitle: trips.title, tripStartsAt: trips.startsAt })
    .from(lostItems)
    .innerJoin(trips, eq(trips.id, lostItems.tripId))
    .leftJoin(owner, eq(owner.id, lostItems.personId))
    .where(and(eq(lostItems.shopId, shopId), eq(lostItems.status, "open")))
    .orderBy(desc(lostItems.createdAt), asc(lostItems.description), asc(lostItems.id))
    .limit(200);
}

/** Open items per person, oldest first. Only seat-tied items have a person. Empty while switched off. */
export async function openLostItemsByPerson(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
): Promise<Map<string, string[]>> {
  const byPerson = new Map<string, string[]>();
  if (personIds.length === 0) return byPerson;
  const rows = await db
    .select({ personId: lostItems.personId, description: lostItems.description })
    .from(lostItems)
    .innerJoin(trips, eq(trips.id, lostItems.tripId))
    .innerJoin(shops, and(eq(shops.id, lostItems.shopId), eq(shops.lostFoundEnabled, true)))
    .where(
      and(
        eq(lostItems.shopId, shopId),
        eq(lostItems.status, "open"),
        inArray(lostItems.personId, [...new Set(personIds)]),
      ),
    )
    .orderBy(lostItems.createdAt, lostItems.description, lostItems.id);
  for (const row of rows) {
    if (!row.personId) continue;
    const list = byPerson.get(row.personId) ?? [];
    list.push(row.description);
    byPerson.set(row.personId, list);
  }
  return byPerson;
}

const UNCLAIMED_LOST_ITEM_COUNTED_MS = 30 * DAY_MS;

/** Every open item tied to a diver, plus unclaimed ones from the last thirty days. */
export async function countOpenLostItems(
  db: DbExecutor,
  shopId: string,
  now: Date,
): Promise<number> {
  const since = new Date(now.getTime() - UNCLAIMED_LOST_ITEM_COUNTED_MS);
  const [row] = await db
    .select({ n: count() })
    .from(lostItems)
    .innerJoin(trips, eq(trips.id, lostItems.tripId))
    .where(
      and(
        eq(lostItems.shopId, shopId),
        eq(lostItems.status, "open"),
        or(isNotNull(lostItems.personId), gte(lostItems.createdAt, since)),
      ),
    );
  return row?.n ?? 0;
}
