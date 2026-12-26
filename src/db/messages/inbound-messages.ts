import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  isNull,
  ne,
  not,
  notExists,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookingArrivalEvents,
  bookings,
  inboundMessages,
  includingRemoved,
  notificationDeliveries,
  people,
  peopleWithRemoved,
  shops,
  staffReplies,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import {
  type InboundChannel,
  MOVE_ASK_NOTE_MAX_LENGTH,
  moveAskProviderId,
  normalizeEmailAddress,
  normalizePhoneAddress,
  phoneMatches,
  truncateInboundBody,
} from "@/lib/messages/inbox";
import { toContactAddress, toEmail } from "@/lib/people/email";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * The shop inbox (ADR 20260907-two-way-inbox). The tenant comes first: senders match inside the resolved shop only.
 * An unauthenticated sender is filed as a stranger. `provider_message_id` makes a redelivery `duplicate` (Meta and
 * SNS both retry). Every read is live.
 */

export type RecordInboundMessageInput = {
  shopId: string;
  channel: InboundChannel;
  /** As the provider gave it; normalised here per channel. */
  fromAddress: string;
  subject?: string | null;
  body: string;
  mediaCount?: number;
  receivedAt: Date;
  providerMessageId: string;
  /** An email's own `Message-ID` header, for threading the reply; null elsewhere. */
  emailMessageId?: string | null;
  /** The provider's id of the outbound message this answers, when a header names one. */
  inReplyToProviderMessageId?: string | null;
  /** Whether the channel vouches for the address (WhatsApp always; email only when SES authenticated it). Required. */
  senderAuthenticated: boolean;
  /** SES's spam verdict failed: filed, but the after-hours ping ignores it. */
  spamFlagged?: boolean;
};

export type RecordInboundMessageResult =
  | { status: "recorded"; id: string; personId: string | null }
  | { status: "duplicate" }
  | { status: "invalid_address" };

/**
 * The person an address belongs to inside one shop, or null. Email matches the lowercased address; a phone is
 * decided by `phoneMatches` against the shop's country, after a last-seven-digits prefilter (a deliberate
 * superset). The oldest live diver wins a tie. Both reads take `for key share`, so a record being merged away is
 * re-read as not live; hence the match and insert share a transaction.
 */
export async function matchPersonByAddress(
  db: DbExecutor,
  shopId: string,
  channel: InboundChannel,
  normalizedAddress: string,
): Promise<string | null> {
  const live = and(eq(peopleWithRemoved.shopId, shopId), isNull(peopleWithRemoved.anonymizedAt));
  if (channel === "email") {
    const [row] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(
          live,
          isNull(peopleWithRemoved.deletedAt),
          eq(peopleWithRemoved.email, toEmail(normalizedAddress)),
        ),
      )
      .orderBy(
        asc(peopleWithRemoved.createdAt),
        asc(peopleWithRemoved.fullName),
        asc(peopleWithRemoved.id),
      )
      .limit(1)
      .for("key share");
    return row?.id ?? null;
  }
  const [shop] = await db
    .select({ country: shops.addressCountry })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  const tail = normalizedAddress.slice(-7);
  const candidates = await db
    .select({ id: peopleWithRemoved.id, phone: peopleWithRemoved.phone })
    .from(peopleWithRemoved)
    .where(
      and(
        live,
        isNull(peopleWithRemoved.deletedAt),
        sql`right(regexp_replace(coalesce(${peopleWithRemoved.phone}, ''), '\\D', '', 'g'), 7) = ${tail}`,
      ),
    )
    .orderBy(
      asc(peopleWithRemoved.createdAt),
      asc(peopleWithRemoved.fullName),
      asc(peopleWithRemoved.id),
    )
    .for("key share");
  return (
    candidates.find((row) => phoneMatches(row.phone, normalizedAddress, shop?.country))?.id ?? null
  );
}

function normalizeAddress(channel: InboundChannel, raw: string): string | null {
  return channel === "email" ? normalizeEmailAddress(raw) : normalizePhoneAddress(raw);
}

/** A subject with each control character (`\p{Cc}`) a space, runs collapsed, then capped at 500; cleaned at write so every reader inherits it. */
function sanitizeSubject(subject: string | null | undefined): string | null {
  return (
    subject
      ?.replace(/\p{Cc}/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500) || null
  );
}

/** Postgres refuses NUL in text, and a refused insert would make SNS retry forever. */
function sanitizeBody(body: string): string {
  return truncateInboundBody(body.replaceAll("\u0000", ""));
}

/** File one inbound message; attribution and reply link are resolved here for both webhooks. */
export async function recordInboundMessage(
  db: DbExecutor,
  input: RecordInboundMessageInput,
): Promise<RecordInboundMessageResult> {
  const fromAddress = normalizeAddress(input.channel, input.fromAddress);
  if (!fromAddress) return { status: "invalid_address" };
  // One transaction, so the match's row lock holds until the message is filed
  // (`matchPersonByAddress`): a merge cannot land between the two.
  return db.transaction((tx) => recordMatchedInboundMessage(tx, input, fromAddress));
}

async function recordMatchedInboundMessage(
  db: DbExecutor,
  input: RecordInboundMessageInput,
  fromAddress: string,
): Promise<RecordInboundMessageResult> {
  const personId =
    input.senderAuthenticated !== true
      ? null
      : await matchPersonByAddress(db, input.shopId, input.channel, fromAddress);
  let inReplyToDeliveryId: string | null = null;
  if (input.inReplyToProviderMessageId) {
    const [delivery] = await db
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.shopId, input.shopId),
          eq(notificationDeliveries.providerMessageId, input.inReplyToProviderMessageId),
        ),
      )
      .limit(1);
    inReplyToDeliveryId = delivery?.id ?? null;
  }

  const [inserted] = await db
    .insert(inboundMessages)
    .values({
      shopId: input.shopId,
      personId,
      channel: input.channel,
      fromAddress,
      subject: sanitizeSubject(input.subject),
      body: sanitizeBody(input.body),
      mediaCount: Math.max(0, Math.floor(input.mediaCount ?? 0)),
      receivedAt: input.receivedAt,
      providerMessageId: input.providerMessageId,
      emailMessageId: input.emailMessageId?.trim().slice(0, 998) || null,
      inReplyToDeliveryId,
      senderAuthenticated: input.senderAuthenticated === true,
      spamFlagged: input.spamFlagged === true,
    })
    .onConflictDoNothing({ target: [inboundMessages.channel, inboundMessages.providerMessageId] })
    .returning({ id: inboundMessages.id });
  return inserted ? { status: "recorded", id: inserted.id, personId } : { status: "duplicate" };
}

type RecordMoveAskResult =
  | { status: "recorded"; id: string }
  | { status: "already" }
  | { status: "not_found" };

/**
 * A diver asks to move a seat (H-20261014-ask-to-move): a request filed in the Inbox, never a move. One standing
 * ask per booking and departure (`moveAskProviderId`); once answered, deleted or moved, a new ask files a new row
 * and retires the old row's provider key.
 */
export async function recordMoveAsk(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    /** The departure on the validated page; refused if staff moved the seat meanwhile. */
    expectedTripId?: string;
    /** From a called-off departure's card (H-20261022-called-off-boat-offers): the seat must be on a cancelled departure. */
    calledOff?: true;
    note?: string | null;
    now: Date;
  },
): Promise<RecordMoveAskResult> {
  return db.transaction(async (tx): Promise<RecordMoveAskResult> => {
    // Re-read after the lock, since staff may have moved or released the seat.
    const locked = await lockSeat(tx, input);
    if (!locked) return { status: "not_found" };
    const lockedTripId = locked.departureId;
    const [seat] = await locked.seatRows(
      tx
        .select({
          personId: peopleWithRemoved.id,
          email: peopleWithRemoved.email,
          phone: peopleWithRemoved.phone,
          tripId: bookings.tripId,
          startsAt: tripsWithDeleted.startsAt,
          cancelledAt: tripsWithDeleted.cancelledAt,
        })
        .from(bookings)
        .innerJoin(
          peopleWithRemoved,
          and(
            eq(peopleWithRemoved.id, bookings.personId),
            eq(peopleWithRemoved.shopId, input.shopId),
            isNull(peopleWithRemoved.deletedAt),
            isNull(peopleWithRemoved.anonymizedAt),
          ),
        )
        .innerJoin(
          tripsWithDeleted,
          and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, input.shopId)),
        )
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, lockedTripId),
            input.expectedTripId ? eq(bookings.tripId, input.expectedTripId) : undefined,
            eq(bookings.status, "booked"),
            // A diver the desk has checked in asks the counter, not the Inbox.
            not(seatCheckedIn),
            isNull(bookings.identityUnconfirmedAt),
            input.calledOff
              ? eq(tripsWithDeleted.status, "cancelled")
              : ne(tripsWithDeleted.status, "cancelled"),
            isNull(tripsWithDeleted.deletedAt),
            notRehearsal(tripsWithDeleted),
          ),
        )
        .limit(1),
      bookings,
    );
    if (!seat || (!input.calledOff && hasSailed(seat.startsAt, input.now))) {
      return { status: "not_found" };
    }
    // Asked again now the seat's lock is held: the read above may have waited
    // on a check-in, and its trail subquery kept the snapshot it started with.
    const [seen] = await tx
      .select({ checkedIn: seatCheckedIn })
      .from(bookings)
      .where(eq(bookings.id, input.bookingId));
    if (seen?.checkedIn) return { status: "not_found" };
    const note = truncateInboundBody(input.note ?? "").slice(0, MOVE_ASK_NOTE_MAX_LENGTH);
    const fromAddress =
      normalizeEmailAddress(seat.email) ?? normalizePhoneAddress(seat.phone) ?? "";
    const providerMessageId = moveAskProviderId(input.bookingId, seat.tripId);
    let body = note;
    const [previous] = await tx
      .select({
        id: inboundMessages.id,
        answeredAt: inboundMessages.answeredAt,
        deletedAt: inboundMessages.deletedAt,
        receivedAt: inboundMessages.receivedAt,
        body: inboundMessages.body,
      })
      .from(inboundMessages)
      .where(
        and(
          eq(inboundMessages.shopId, input.shopId),
          eq(inboundMessages.channel, "page"),
          eq(inboundMessages.providerMessageId, providerMessageId),
        ),
      )
      .limit(1)
      .for("update");
    if (previous) {
      const open = !previous.answeredAt && !previous.deletedAt;
      // On the called-off card, an ask the diver sent while the boat was still
      // going was about a departure that no longer sails: it has lapsed, and
      // this ask replaces it (`askLapsedByCallOff`).
      const lapsed =
        open &&
        input.calledOff === true &&
        askLapsedByCallOff(previous.receivedAt, seat.cancelledAt);
      if (open && !lapsed) return { status: "already" };
      // The diver's own words from the lapsed ask ("must be back Sunday")
      // still hold for the desk: they follow the offer in the new row.
      if (lapsed) body = carriedMoveAskNote(note, previous.body);
      // Keep the original identity/body and any reply foreign keys. Only the
      // current request owns the canonical key used by the pending reader. A
      // lapsed ask stops waiting in the Inbox the way a move answers one.
      await tx
        .update(inboundMessages)
        .set({
          providerMessageId: `${providerMessageId}:superseded:${previous.id}`,
          ...(lapsed ? { answeredAt: input.now } : {}),
        })
        .where(and(eq(inboundMessages.shopId, input.shopId), eq(inboundMessages.id, previous.id)));
    }
    const [filed] = await tx
      .insert(inboundMessages)
      .values({
        shopId: input.shopId,
        personId: seat.personId,
        channel: "page",
        fromAddress,
        body,
        receivedAt: input.now,
        providerMessageId,
        keywordIntent: "move",
        bookingId: input.bookingId,
        // The booking capability vouched for the identity; this is never a reply target.
        senderAuthenticated: true,
      })
      .returning({ id: inboundMessages.id });
    return filed ? { status: "recorded", id: filed.id } : { status: "already" };
  });
}

/** Whether an ask predates the departure's call-off (H-20261022-called-off-boat-offers). */
function askLapsedByCallOff(receivedAt: Date, cancelledAt: Date | null): boolean {
  return cancelledAt !== null && receivedAt.getTime() < cancelledAt.getTime();
}

/** A new ask's note, then a lapsed ask's own words, within the length a note may have. */
function carriedMoveAskNote(note: string, carried: string): string {
  return [note, carried.trim()]
    .filter((part) => part !== "")
    .join("\n\n")
    .slice(0, MOVE_ASK_NOTE_MAX_LENGTH);
}

/** The diver's own words and send time, never a staff reply or contact details. */
export type PendingMoveAsk = { note: string; sentAt: Date };

/** The standing request for this live booking's current departure (H-20261014-ask-to-move); re-joined against a concurrent move. */
export async function getPendingMoveAsk(
  db: DbExecutor,
  {
    shopId,
    bookingId,
    knownTripId,
    calledOff,
  }: {
    shopId: string;
    bookingId: string;
    knownTripId?: string;
    /** The called-off card's ask (`recordMoveAsk`'s `calledOff`): it stands only on a cancelled departure. */
    calledOff?: true;
  },
): Promise<PendingMoveAsk | null> {
  const tripId =
    knownTripId ??
    (
      await db
        .select({ tripId: bookings.tripId })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
        .limit(1)
    )[0]?.tripId;
  if (!tripId) return null;
  const [row] = await db
    .select({ note: inboundMessages.body, sentAt: inboundMessages.receivedAt })
    .from(inboundMessages)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, inboundMessages.bookingId),
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        eq(bookings.status, "booked"),
        not(seatCheckedIn),
        isNull(bookings.identityUnconfirmedAt),
        eq(bookings.personId, inboundMessages.personId),
      ),
    )
    .innerJoin(
      people,
      and(eq(people.id, bookings.personId), eq(people.shopId, shopId), isNull(people.anonymizedAt)),
    )
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .where(
      and(
        eq(inboundMessages.shopId, shopId),
        eq(inboundMessages.bookingId, bookingId),
        eq(inboundMessages.channel, "page"),
        eq(inboundMessages.keywordIntent, "move"),
        eq(inboundMessages.providerMessageId, moveAskProviderId(bookingId, tripId)),
        isNull(inboundMessages.answeredAt),
        isNull(inboundMessages.deletedAt),
        calledOff
          ? and(
              eq(trips.status, "cancelled"),
              // `askLapsedByCallOff`, in SQL: an ask from before the call-off does not stand.
              gte(inboundMessages.receivedAt, trips.cancelledAt),
            )
          : ne(trips.status, "cancelled"),
        notRehearsal(trips),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Whether this booking's current departure has a standing request (H-20261014-ask-to-move). */
export async function hasMoveAsk(
  db: DbExecutor,
  {
    shopId,
    bookingId,
    knownTripId,
    calledOff,
  }: { shopId: string; bookingId: string; knownTripId?: string; calledOff?: true },
): Promise<boolean> {
  return (await getPendingMoveAsk(db, { shopId, bookingId, knownTripId, calledOff })) !== null;
}

/** The shop a reply-to token names, or null for a token nobody holds. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function shopIdForInboundEmailToken(
  db: DbExecutor,
  token: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.inboundEmailToken, token))
    .limit(1);
  return row?.id ?? null;
}

const liveMessage = (shopId: string) =>
  and(eq(inboundMessages.shopId, shopId), isNull(inboundMessages.deletedAt));

export type InboxRow = {
  message: typeof inboundMessages.$inferSelect;
  /** The matched diver's name, or null for an unknown sender. */
  personName: string | null;
};

/** The shop inbox, paged: unanswered first, newest first (ADR 20260827-people-not-lists). */
export async function pagedInboxMessages(db: AppDb, shopId: string, options: { page?: number }) {
  const where = liveMessage(shopId);
  return offsetPage<InboxRow>({
    page: options.page,
    pageSize: PAGE_SIZE.list,
    countRows: async () => {
      const [row] = await db.select({ value: count() }).from(inboundMessages).where(where);
      return row?.value ?? 0;
    },
    fetchRows: (offset, limit) =>
      db
        .select({ message: inboundMessages, personName: peopleWithRemoved.fullName })
        .from(inboundMessages)
        // Shop condition repeated on the join so the tenant scope is visible here, not trusted to a writer.
        .leftJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, inboundMessages.personId),
            eq(peopleWithRemoved.shopId, shopId),
          ),
        )
        .where(where)
        .orderBy(
          sql`case when ${inboundMessages.answeredAt} is null then 0 else 1 end`,
          desc(inboundMessages.receivedAt),
          desc(inboundMessages.threadSeq),
        )
        .offset(offset)
        .limit(limit),
  });
}

/** How many live messages nobody has answered — what Today reports. */
export async function countUnansweredMessages(db: DbExecutor, shopId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(inboundMessages)
    .where(and(liveMessage(shopId), isNull(inboundMessages.answeredAt)));
  return row?.value ?? 0;
}

export type ThreadEntry =
  | { direction: "inbound"; message: typeof inboundMessages.$inferSelect }
  | {
      direction: "outbound";
      reply: typeof staffReplies.$inferSelect;
      sentByName: string | null;
    };

/** One diver's conversation with the shop, oldest first, both halves live and shop-scoped. */
export async function personThread(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<ThreadEntry[]> {
  const [inbound, outbound] = await queryAll(db, [
    () =>
      db
        .select()
        .from(inboundMessages)
        .where(and(liveMessage(shopId), eq(inboundMessages.personId, personId)))
        .orderBy(asc(inboundMessages.receivedAt), asc(inboundMessages.threadSeq)),
    () =>
      db
        .select({ reply: staffReplies, sentByName: peopleWithRemoved.fullName })
        .from(staffReplies)
        // Shop condition on the join, as in `pagedInboxMessages`; left join, so another shop's id yields a null name.
        .leftJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, staffReplies.sentByPersonId),
            eq(peopleWithRemoved.shopId, shopId),
          ),
        )
        .where(
          and(
            eq(staffReplies.shopId, shopId),
            eq(staffReplies.personId, personId),
            isNull(staffReplies.deletedAt),
          ),
        )
        .orderBy(asc(staffReplies.sentAt), asc(staffReplies.threadSeq)),
  ]);
  const entries: ThreadEntry[] = [
    ...inbound.map((message) => ({ direction: "inbound" as const, message })),
    ...outbound.map(({ reply, sentByName }) => ({
      direction: "outbound" as const,
      reply,
      sentByName,
    })),
  ];
  const at = (entry: ThreadEntry) =>
    entry.direction === "inbound" ? entry.message.receivedAt : entry.reply.sentAt;
  const writtenAt = (entry: ThreadEntry) =>
    entry.direction === "inbound" ? entry.message.threadSeq : entry.reply.threadSeq;
  return entries.sort((a, b) => at(a).getTime() - at(b).getTime() || writtenAt(a) - writtenAt(b));
}

/** One live message by id, inside the shop. */
export async function getInboundMessage(db: DbExecutor, shopId: string, messageId: string) {
  const [row] = await db
    .select()
    .from(inboundMessages)
    .where(and(liveMessage(shopId), eq(inboundMessages.id, messageId)))
    .limit(1);
  return row ?? null;
}

export async function lockLiveMessage(tx: AppTransaction, shopId: string, messageId: string) {
  const [row] = await tx
    .select()
    .from(inboundMessages)
    .where(and(liveMessage(shopId), eq(inboundMessages.id, messageId)))
    .limit(1)
    .for("update");
  return row ?? null;
}

export async function findUnansweredDelivery(
  db: DbExecutor,
  input: { shopId: string; channel: InboundChannel; providerMessageId: string; since: Date },
): Promise<string | null> {
  const later = alias(inboundMessages, "later_message");
  const [row] = await db
    .select({ id: inboundMessages.id })
    .from(inboundMessages)
    .where(
      and(
        liveMessage(input.shopId),
        notExists(
          db
            .select({ id: later.id })
            .from(later)
            .where(
              and(
                eq(later.shopId, input.shopId),
                eq(later.channel, input.channel),
                eq(later.fromAddress, inboundMessages.fromAddress),
                gt(later.threadSeq, inboundMessages.threadSeq),
                isNull(later.deletedAt),
              ),
            ),
        ),
        notExists(
          db
            .select({ id: bookingArrivalEvents.id })
            .from(bookingArrivalEvents)
            .innerJoin(bookings, eq(bookings.id, bookingArrivalEvents.bookingId))
            .where(
              and(
                eq(bookingArrivalEvents.shopId, input.shopId),
                eq(bookings.personId, inboundMessages.personId),
                gt(bookingArrivalEvents.occurredAt, inboundMessages.receivedAt),
              ),
            ),
        ),
        eq(inboundMessages.channel, input.channel),
        eq(inboundMessages.providerMessageId, input.providerMessageId),
        gte(inboundMessages.receivedAt, input.since),
        isNull(inboundMessages.keywordIntent),
        isNull(inboundMessages.answeredAt),
        notExists(
          db
            .select({ id: staffReplies.id })
            .from(staffReplies)
            .where(
              and(
                eq(staffReplies.shopId, input.shopId),
                eq(staffReplies.inboundMessageId, inboundMessages.id),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/** When this diver last wrote on a channel (Meta's 24-hour window), or null. */
export async function lastInboundAt(
  db: DbExecutor,
  shopId: string,
  personId: string,
  channel: InboundChannel,
): Promise<Date | null> {
  const [row] = await db
    .select({ receivedAt: inboundMessages.receivedAt })
    .from(inboundMessages)
    .where(
      and(
        liveMessage(shopId),
        eq(inboundMessages.personId, personId),
        eq(inboundMessages.channel, channel),
      ),
    )
    .orderBy(desc(inboundMessages.receivedAt), desc(inboundMessages.threadSeq))
    .limit(1);
  return row?.receivedAt ?? null;
}

/** Stamp a message answered. Superseded move requests cannot answer a later generation. */
export async function markInboundAnswered(
  db: DbExecutor,
  shopId: string,
  messageId: string,
  now: Date = nowDate(),
  expectedReceivedAt?: Date,
): Promise<boolean> {
  const updated = await db
    .update(inboundMessages)
    .set({ answeredAt: now })
    .where(
      and(
        liveMessage(shopId),
        eq(inboundMessages.id, messageId),
        expectedReceivedAt ? eq(inboundMessages.receivedAt, expectedReceivedAt) : undefined,
        or(
          ne(inboundMessages.channel, "page"),
          notLike(inboundMessages.providerMessageId, "move-ask:%:superseded:%"),
        ),
      ),
    )
    .returning({ id: inboundMessages.id });
  return updated.length > 0;
}

/** "Move back to waiting"; idempotent, a no-op outside the shop. */
export async function reopenInboundMessage(
  db: DbExecutor,
  shopId: string,
  messageId: string,
  expectedReceivedAt?: Date,
): Promise<boolean> {
  const updated = await db
    .update(inboundMessages)
    .set({ answeredAt: null })
    .where(
      and(
        liveMessage(shopId),
        eq(inboundMessages.id, messageId),
        expectedReceivedAt ? eq(inboundMessages.receivedAt, expectedReceivedAt) : undefined,
        or(
          ne(inboundMessages.channel, "page"),
          notLike(inboundMessages.providerMessageId, "move-ask:%:superseded:%"),
        ),
      ),
    )
    .returning({ id: inboundMessages.id });
  return updated.length > 0;
}

/**
 * Soft delete a stranger's message (ADR 20260820-every-delete-is-soft). `person_id is null` is in the `where`, not
 * left to the caller: a posted diver-linked id would erase their side of the conversation and close the 24-hour window.
 */
export async function deleteStrangerInboundMessage(
  db: DbExecutor,
  shopId: string,
  messageId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const updated = await db
    .update(inboundMessages)
    .set({ deletedAt: now })
    .where(
      and(liveMessage(shopId), isNull(inboundMessages.personId), eq(inboundMessages.id, messageId)),
    )
    .returning({ id: inboundMessages.id });
  return updated.length > 0;
}

export type RecordStaffReplyInput = {
  /** Pre-minted by `sendStaffReply`, whose idempotency key `staff-reply/<id>` must name this row. */
  id?: string;
  shopId: string;
  personId: string;
  inboundMessageId: string | null;
  channel: InboundChannel;
  toAddress: string;
  body: string;
  locale: string;
  /** Null when DiveDay answered for the shop (ADR 20260909-reply-keywords). */
  sentByPersonId: string | null;
  /** Whether a sent reply answers its message; false for one that hands work over, so it stays on the worklist. */
  marksAnswered?: boolean;
  delivery:
    | { status: "sent"; providerMessageId: string }
    | { status: "not_configured" }
    | { status: "failed"; errorCode?: string; detail?: string };
  sentAt?: Date;
};

/** Record a reply; a failed one leaves the message unanswered and keeps the failure. */
export async function recordStaffReply(db: DbExecutor, input: RecordStaffReplyInput) {
  const sentAt = input.sentAt ?? nowDate();
  const [reply] = await db
    .insert(staffReplies)
    .values({
      ...(input.id ? { id: input.id } : {}),
      shopId: input.shopId,
      personId: input.personId,
      inboundMessageId: input.inboundMessageId,
      channel: input.channel,
      toAddress: toContactAddress(input.toAddress),
      body: input.body,
      locale: input.locale,
      sentByPersonId: input.sentByPersonId,
      status: input.delivery.status,
      providerMessageId: input.delivery.status === "sent" ? input.delivery.providerMessageId : null,
      sendErrorCode: input.delivery.status === "failed" ? (input.delivery.errorCode ?? null) : null,
      sendError: input.delivery.status === "failed" ? (input.delivery.detail ?? null) : null,
      sentAt,
    })
    .returning();
  if (input.delivery.status === "sent" && input.inboundMessageId && input.marksAnswered !== false) {
    await markInboundAnswered(db, input.shopId, input.inboundMessageId, sentAt);
  }
  return reply;
}

/** A diver texted CANCEL about a seat: it opted them out of texts only, so the desk hears it against the seat. One row per seat per text. */
export async function recordCancelByText(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    bookingId: string;
    phone: string;
    word: string;
    receivedAt: Date;
    providerMessageId: string;
  },
): Promise<boolean> {
  const [filed] = await db
    .insert(inboundMessages)
    .values({
      shopId: input.shopId,
      personId: input.personId,
      channel: "sms",
      fromAddress: toContactAddress(input.phone),
      body: sanitizeBody(input.word),
      receivedAt: input.receivedAt,
      providerMessageId: `${input.providerMessageId}:${input.bookingId}`,
      keywordIntent: "cancel",
      bookingId: input.bookingId,
    })
    .onConflictDoNothing({ target: [inboundMessages.channel, inboundMessages.providerMessageId] })
    .returning({ id: inboundMessages.id });
  return filed !== undefined;
}
