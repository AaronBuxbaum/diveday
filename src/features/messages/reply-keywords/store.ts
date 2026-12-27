import { and, asc, count, desc, eq, gte, isNotNull, isNull, lte, ne, not, or } from "drizzle-orm";
import { heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { previewPartyCancel, selfCancelBooking } from "@/db/bookings/bookings";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { type getInboundMessage, lockLiveMessage } from "@/db/messages/inbound-messages";
import { sendStaffReply } from "@/db/messages/staff-reply";
import type { InboundKeywordIntent } from "@/db/schema";
import {
  bookings,
  inboundMessages,
  notificationDeliveries,
  people,
  shops,
  trips,
} from "@/db/schema/index";
import { markPersonRunningLate, pingWhenMarked } from "@/features/boarding/running-late";
import {
  type CancellationRefundSeen,
  sendBookingCancelledNotice,
} from "@/features/bookings/booking-cancelled-notice";
import { partyCounts, settleReleasedPartySeats } from "@/features/bookings/self-cancel-settle";
import { refundCancelledSeat } from "@/features/money/owed-cancellation-refunds";
import { normalizeEmailAddress, normalizePhoneAddress } from "@/lib/messages/inbox";
import {
  type NotificationProvider,
  type ReplyKeywordAnswer,
  recipientLocale,
  replyKeywordSmsText,
  replyKeywordText,
  type SmsProvider,
} from "@/lib/messages/notifications";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

import { tripLastRemindedByText } from "./reminder-thread";
import {
  CONFIRMATION_WINDOW_MS,
  confirmationCode,
  confirmationCodeMatches,
  parseReplyKeyword,
} from "./rules";

/**
 * The sender is authenticated by an address only (ADR 20260909-reply-keywords):
 * no keyword from an unattributed message, the first `C` only sends a code, a
 * code counts only while that `C` is pending, and cancelling is `selfCancelBooking`.
 */

/** What the inbound path did with one message. Codes, for logs and tests. */
export type ReplyKeywordOutcome =
  | "already_handled"
  | "not_a_keyword"
  /** A keyword from an address nobody on the roster holds, or that no channel vouched for. */
  | "unknown_sender"
  /** Too many messages from this address too fast; nothing was interpreted. */
  | "rate_limited"
  /** `M`: the shop will pick it up, and the message stays on the worklist. */
  | "handed_off"
  /** `LATE`: the soonest open seat now says "Running late" on the arrivals list. */
  | "running_late"
  /** `LATE` from a diver with no seat it could be about. Left for a person. */
  | "nothing_late"
  /** `C`: the departure was named and a code sent. Nothing has changed yet. */
  | "awaiting_confirmation"
  /** `C` from a diver with no seat this could mean. */
  | "nothing_to_cancel"
  /** `C` from a diver holding several seats and no way to tell which. */
  | "ambiguous"
  /** The code matched. The seat is released. */
  | "cancelled"
  /** The code did not match a pending cancellation. */
  | "code_mismatch"
  /** The code matched but the seat could no longer be released. */
  | "cancel_refused";

export type HandleReplyKeywordInput = {
  shopId: string;
  /** The message `recordInboundMessage` just filed. */
  inboundMessageId: string;
  repeated?: boolean;
  now?: Date;
  provider?: NotificationProvider;
  sms?: SmsProvider;
};

/**
 * The brute-force ceiling on guessing a six-character code. Over it the message
 * is filed for a staffer, so a chatty diver loses only the shortcut.
 */
const KEYWORD_MESSAGES_PER_HOUR = 10;

/** Cancellable seats considered for one `C`. A diver past this is ambiguous by any measure. */
const MAX_CANDIDATE_BOOKINGS = 20;

type CandidateBooking = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
};

/**
 * Mirrors `selfCancelBooking`'s pre-checks, so this never offers a seat the
 * domain function would then refuse.
 */
async function cancellableBookings(
  db: DbExecutor,
  shopId: string,
  personId: string,
  now: Date,
): Promise<CandidateBooking[]> {
  const rows = await db
    .select({
      bookingId: bookings.id,
      tripId: trips.id,
      tripTitle: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
        eq(bookings.status, "booked"),
        not(seatCheckedIn),
        // Not a minor's seat whose contact a party's lead typed: that mailbox
        // may not cancel it (`seatAddressIsLeadTyped`).
        or(isNull(bookings.contactTypedByLeadAt), isNotNull(bookings.claimedAt)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(MAX_CANDIDATE_BOOKINGS);
  const open: CandidateBooking[] = [];
  for (const row of rows) {
    if (hasSailed(row.startsAt, now)) continue;
    // Counted aboard a boat past its time: `selfCancelBooking` refuses it (H-20261015-aboard-diver-removal-at).
    const held = await heldAtTheDoor(db, {
      shopId,
      tripId: row.tripId,
      startsAt: row.startsAt,
      now,
      bookingIds: [row.bookingId],
    });
    if (!held.has(row.bookingId)) open.push(row);
  }
  return open;
}

/** Only ever used to pick among seats this diver can already cancel, never as authority. */
async function bookingFromThread(
  db: DbExecutor,
  shopId: string,
  deliveryId: string | null,
): Promise<string | null> {
  if (!deliveryId) return null;
  const [row] = await db
    .select({ bookingId: notificationDeliveries.bookingId })
    .from(notificationDeliveries)
    .where(
      and(eq(notificationDeliveries.id, deliveryId), eq(notificationDeliveries.shopId, shopId)),
    )
    .limit(1);
  return row?.bookingId ?? null;
}

async function threadedCandidate(
  db: DbExecutor,
  shopId: string,
  message: typeof inboundMessages.$inferSelect,
  candidates: CandidateBooking[],
): Promise<CandidateBooking | undefined> {
  if (message.channel === "sms" && !message.inReplyToDeliveryId) {
    const remindedTripId = await tripLastRemindedByText(db, shopId, message);
    return candidates.find((booking) => booking.tripId === remindedTripId);
  }
  const threaded = await bookingFromThread(db, shopId, message.inReplyToDeliveryId);
  return candidates.find((booking) => booking.bookingId === threaded);
}

/** Whether this diver has asked to cancel recently enough that a code is still live. */
async function cancelPending(
  db: DbExecutor,
  shopId: string,
  message: typeof inboundMessages.$inferSelect,
  now: Date,
): Promise<boolean> {
  if (!message.personId) return false;
  const [row] = await db
    .select({ id: inboundMessages.id })
    .from(inboundMessages)
    .where(
      and(
        eq(inboundMessages.shopId, shopId),
        eq(inboundMessages.personId, message.personId),
        eq(inboundMessages.channel, message.channel),
        eq(inboundMessages.fromAddress, message.fromAddress),
        eq(inboundMessages.keywordIntent, "cancel"),
        isNull(inboundMessages.deletedAt),
        // Two windows, matching what `confirmationCodeMatches` will accept.
        gte(inboundMessages.receivedAt, new Date(now.getTime() - 2 * CONFIRMATION_WINDOW_MS)),
        // Not a strict `<`: the `C` and its code can share a `received_at`, so
        // this message is excluded by id instead.
        lte(inboundMessages.receivedAt, message.receivedAt),
        ne(inboundMessages.id, message.id),
      ),
    )
    .orderBy(desc(inboundMessages.receivedAt), desc(inboundMessages.threadSeq))
    .limit(1);
  return Boolean(row);
}

async function overKeywordCap(
  db: DbExecutor,
  shopId: string,
  message: typeof inboundMessages.$inferSelect,
  now: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ value: count() })
    .from(inboundMessages)
    .where(
      and(
        eq(inboundMessages.shopId, shopId),
        eq(inboundMessages.channel, message.channel),
        eq(inboundMessages.fromAddress, message.fromAddress),
        isNull(inboundMessages.deletedAt),
        gte(inboundMessages.receivedAt, new Date(now.getTime() - HOUR_MS)),
      ),
    );
  return (row?.value ?? 0) > KEYWORD_MESSAGES_PER_HOUR;
}

async function stampIntent(
  db: DbExecutor,
  shopId: string,
  messageId: string,
  intent: InboundKeywordIntent,
): Promise<void> {
  await db
    .update(inboundMessages)
    .set({ keywordIntent: intent })
    .where(and(eq(inboundMessages.shopId, shopId), eq(inboundMessages.id, messageId)));
}

type CodeReply = {
  input: HandleReplyKeywordInput;
  personId: string;
  message: NonNullable<Awaited<ReturnType<typeof getInboundMessage>>>;
  code: string;
  now: Date;
  answer: KeywordAnswerer;
  send: KeywordSender;
  afterCommit: AfterCommit[];
};

async function confirmCancellationByCode(
  db: DbExecutor,
  { input, personId, message, code, now, answer, send, afterCommit }: CodeReply,
): Promise<ReplyKeywordOutcome> {
  if (!(await cancelPending(db, input.shopId, message, now))) return "not_a_keyword";

  const candidates = await cancellableBookings(db, input.shopId, personId, now);
  const sentTo = {
    shopId: input.shopId,
    personId,
    channel: message.channel,
    toAddress: message.fromAddress,
  };
  const matched = candidates.find((booking) =>
    confirmationCodeMatches(code, { ...sentTo, ...booking }, now.getTime()),
  );
  if (!matched) {
    answer({ code: "codeMismatch" }, false);
    return "code_mismatch";
  }

  // A lead's unclaimed seats go with them, as on `/ready`.
  const cancelled = await selfCancelBooking(db, {
    shopId: input.shopId,
    bookingId: matched.bookingId,
    now,
    withUnclaimedParty: true,
  });
  if (!cancelled.ok) {
    // Never distinguished to the diver: the shop is who says what now.
    answer({ code: "cancelRefused" }, false);
    return "cancel_refused";
  }
  await stampIntent(db, input.shopId, message.id, "confirm");
  afterCommit.push((after) =>
    settleCancelledSeat(after, input, matched, cancelled, now, (refunded) =>
      send(after, { code: "cancelled", departure: matched, refunded }, true),
    ),
  );
  return "cancelled";
}

async function settleCancelledSeat(
  db: AppDb,
  input: HandleReplyKeywordInput,
  matched: CandidateBooking,
  cancelled: Extract<Awaited<ReturnType<typeof selfCancelBooking>>, { ok: true }>,
  now: Date,
  answer: (refunded: boolean) => Promise<void>,
): Promise<void> {
  await trackEvent({ name: "booking_cancelled", source: "diver" });

  // H-20260724-payment-deposit-cancellation-refund
  // Caught: the seat is already released and the diver is owed a confirmation.
  let refund: CancellationRefundSeen = { status: "not_attempted" };
  try {
    refund = await refundCancelledSeat(db, {
      shopId: input.shopId,
      bookingId: matched.bookingId,
      by: "diver",
    });
    if (
      refund.status !== "no_policy" &&
      refund.status !== "unpaid" &&
      refund.status !== "not_owed" &&
      refund.status !== "credit_returned"
    ) {
      await trackEvent({ name: "refund_issued", auto: true, status: refund.status });
    }
  } catch {
    log("reply_keyword.refund_failed", "error", {
      shopId: input.shopId,
      bookingId: matched.bookingId,
    });
  }

  await answer(refund.status === "refunded");
  // To the address on record, as from `/ready`. Never throws.
  await sendBookingCancelledNotice(
    db,
    {
      shopId: input.shopId,
      bookingId: matched.bookingId,
      cancelledBy: "diver",
      // `selfCancelBooking` only ever cancels a booked seat.
      from: "booked",
      refund,
      party: partyCounts(cancelled.party),
    },
    { provider: input.provider, now },
  );
  await settleReleasedPartySeats(
    db,
    { shopId: input.shopId, leadBookingId: matched.bookingId, party: cancelled.party },
    { provider: input.provider, now },
  );
}

/** What the message asks is saved with the mark that it was done, so a failed delivery can be tried again and a landed one is not done twice. Sends and refunds follow the commit. */
export async function handleInboundReplyKeyword(
  db: AppDb,
  input: HandleReplyKeywordInput,
): Promise<ReplyKeywordOutcome> {
  const afterCommit: AfterCommit[] = [];
  const outcome = await db.transaction((tx) => actOnReplyKeyword(tx, input, afterCommit));
  for (const follow of afterCommit) await follow(db);
  return outcome;
}

async function actOnReplyKeyword(
  db: AppTransaction,
  input: HandleReplyKeywordInput,
  afterCommit: AfterCommit[],
): Promise<ReplyKeywordOutcome> {
  const now = input.now ?? nowDate();
  const message = await lockLiveMessage(db, input.shopId, input.inboundMessageId);
  if (!message) return "not_a_keyword";
  if (message.keywordIntent) return "already_handled";
  // The whole identity check, upstream of the parse: nothing about an
  // unattributed message is interpreted.
  const { personId } = message;
  if (!personId) {
    const parsed = parseReplyKeyword(message.body);
    return parsed.kind === "none" ? "not_a_keyword" : "unknown_sender";
  }
  const parsed = parseReplyKeyword(message.body);
  if (parsed.kind === "none") return "not_a_keyword";
  if (await overKeywordCap(db, input.shopId, message, now)) {
    log("reply_keyword.rate_limited", "warn", {
      shopId: input.shopId,
      messageId: message.id,
      channel: message.channel,
    });
    return "rate_limited";
  }

  const [shop] = await db
    .select({ name: shops.name, defaultLocale: shops.defaultLocale, timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .limit(1);
  const [person] = await db
    .select({ locale: people.locale, email: people.email, phone: people.phone })
    .from(people)
    .where(
      and(eq(people.id, personId), eq(people.shopId, input.shopId), isNull(people.anonymizedAt)),
    )
    .limit(1);
  if (!shop || !person) return "unknown_sender";
  // Stricter than attribution: the address on file must be the one that wrote,
  // exactly, with no shop-country resolution in between.
  const onFile =
    message.channel === "email"
      ? normalizeEmailAddress(person.email)
      : normalizePhoneAddress(person.phone);
  if (onFile !== message.fromAddress) return "unknown_sender";

  const locale = recipientLocale(person.locale, shop.defaultLocale);
  const send: KeywordSender = async (after, reply, marksAnswered) => {
    const sent = await sendStaffReply(after, {
      shopId: input.shopId,
      personId,
      messageId: message.id,
      body: (message.channel === "sms" ? replyKeywordSmsText : replyKeywordText)(
        { name: shop.name, timezone: shop.timezone, locale },
        reply,
      ),
      sentByPersonId: null,
      marksAnswered,
      now,
      provider: input.provider,
      sms: input.sms,
    });
    if (sent.status !== "sent") {
      log("reply_keyword.answer_not_sent", "warn", {
        shopId: input.shopId,
        messageId: message.id,
        status: sent.status,
        reason: sent.reason,
      });
    }
  };
  const answer: KeywordAnswerer = (reply, marksAnswered) => {
    afterCommit.push((after) => send(after, reply, marksAnswered));
  };

  if (parsed.kind === "intent" && parsed.intent === "late") {
    return await handleLate(db, {
      shopId: input.shopId,
      personId,
      messageId: message.id,
      now,
      saidAt: input.repeated ? message.receivedAt : undefined,
      answer,
      afterCommit,
    });
  }
  if (parsed.kind === "intent") {
    return parsed.intent === "move"
      ? await handleMove(db, input.shopId, message.id, answer)
      : await handleCancelRequest(db, {
          shopId: input.shopId,
          personId,
          message,
          now,
          answer,
        });
  }

  return confirmCancellationByCode(db, {
    input,
    personId,
    message,
    code: parsed.code,
    now,
    answer,
    send,
    afterCommit,
  });
}

type AfterCommit = (db: AppDb) => Promise<unknown>;

/** Sends one keyword answer; `marksAnswered` takes the message off the worklist. */
type KeywordSender = (
  db: AppDb,
  reply: ReplyKeywordAnswer,
  marksAnswered: boolean,
) => Promise<void>;

type KeywordAnswerer = (reply: ReplyKeywordAnswer, marksAnswered: boolean) => void;

async function handleMove(
  db: DbExecutor,
  shopId: string,
  messageId: string,
  answer: KeywordAnswerer,
): Promise<ReplyKeywordOutcome> {
  await stampIntent(db, shopId, messageId, "move");
  // Left unanswered: a person still has to do this.
  answer({ code: "moveHandoff" }, false);
  return "handed_off";
}

/** No confirmation code, unlike `C`: it releases and gates nothing. */
async function handleLate(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    messageId: string;
    now: Date;
    saidAt?: Date;
    answer: KeywordAnswerer;
    afterCommit: AfterCommit[];
  },
): Promise<ReplyKeywordOutcome> {
  const { shopId, messageId, answer } = input;
  await stampIntent(db, shopId, messageId, "late");
  const marked = await markPersonRunningLate(db, {
    shopId,
    personId: input.personId,
    now: input.now,
    saidAt: input.saidAt,
  });
  if (marked.status === "closed") {
    answer({ code: "lateNothing" }, false);
    return "nothing_late";
  }
  input.afterCommit.push((after) => pingWhenMarked(after, shopId, marked));
  answer({ code: "lateNoted" }, true);
  return "running_late";
}

async function handleCancelRequest(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    message: typeof inboundMessages.$inferSelect;
    now: Date;
    answer: KeywordAnswerer;
  },
): Promise<ReplyKeywordOutcome> {
  const { shopId, personId, message, now, answer } = input;
  const candidates = await cancellableBookings(db, shopId, personId, now);
  const [firstCandidate] = candidates;
  if (!firstCandidate) {
    await stampIntent(db, shopId, message.id, "cancel");
    // Left unanswered: a diver asking to cancel something we cannot find is a
    // person who needs a person.
    answer({ code: "nothingToCancel" }, false);
    return "nothing_to_cancel";
  }

  let subject = firstCandidate;
  if (candidates.length > 1) {
    // Never guess between two departures: with no thread or reminder to read, hand over.
    const fromThread = await threadedCandidate(db, shopId, message, candidates);
    if (!fromThread) {
      await stampIntent(db, shopId, message.id, "cancel");
      answer({ code: "ambiguous" }, false);
      return "ambiguous";
    }
    subject = fromThread;
  }

  const code = confirmationCode(
    {
      shopId,
      bookingId: subject.bookingId,
      personId,
      channel: message.channel,
      toAddress: message.fromAddress,
      tripId: subject.tripId,
      startsAt: subject.startsAt,
    },
    now.getTime(),
  );
  // The pending state stands whatever the send does: a code nobody received cancels nothing.
  await stampIntent(db, shopId, message.id, "cancel");
  // The lead is told before confirming; `previewPartyCancel` reads what the
  // cancel itself will decide.
  const party = await previewPartyCancel(db, {
    shopId,
    leadBookingId: subject.bookingId,
    now,
  });
  answer(
    { code: "confirmCancel", departure: subject, confirmationCode: code, partySeats: party.goes },
    true,
  );
  return "awaiting_confirmation";
}
