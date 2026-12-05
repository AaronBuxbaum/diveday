import { z } from "zod";
import { REPLY_BODY_MAX_LENGTH } from "@/lib/messages/inbox";
import { EMERGENCY_READERS_LISTED, EMERGENCY_READS_LISTED } from "@/lib/reports/weekly-digest";
import { calendarDateSchema, emailAddressSchema, localeSchema } from "./kind-fields";

/**
 * Who a reply reaches and where the sender can be written to — the two
 * facts a receiving mailbox expects of a legitimate sender and that no kind
 * above carries on its own (ADR 20260902-sender-standards-for-ses).
 *
 * Both optional, and resolved from the shop row at send time by
 * `src/db/messages/notifications/` rather than threaded through every composer:
 * every DiveDay email leaves as `notifications@ses.dive.day` but greets as the
 * shop, so a diver who hits reply should reach the shop's front desk
 * (`shops.contact_email`), and a commercial send — one carrying an
 * `unsubscribeUrl` — has to name the sender's postal address (CAN-SPAM
 * 16 CFR 316.2). A shop with neither on file sends without them; nothing
 * here guesses a street or an inbox on a shop's behalf.
 */
/**
 * What a staffer wrote back to a diver, on email (ADR 20260907-two-way-inbox).
 * The body is the staffer's own words and the subject is the thread's; the
 * only thing this kind adds to them is the `In-Reply-To`/`References` pair
 * that files the mail into the diver's thread. `replyId` is the
 * `staff_replies` row, minted before the send, so the idempotency key is
 * stable across a retry.
 */
/**
 * The rules a stored `Message-ID` must clear before it can thread a reply.
 *
 * Named and exported through `threadableMessageId` because the schema is not
 * the only reader: the caller that decides whether to *populate* `inReplyTo`
 * has to agree with it exactly. When it restated one clause of this by hand — a
 * control-character test, without the length rules beside it — a diver could
 * poison their own thread by sending mail with a two-character `Message-ID`:
 * the call site passed it, `notify`'s `parse` threw, and the staffer's answer
 * was reported to them as a provider failure that would never clear. Ask the
 * rule, never restate it.
 */
const threadableMessageIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(998)
  .refine((value) => !/\p{Cc}/u.test(value));

/**
 * The stored `Message-ID` if it can thread a reply, `undefined` if it cannot.
 *
 * A value this refuses is dropped and the mail still goes: losing the thread
 * beats losing the answer, and a sender who chose the header gets neither a
 * broken conversation nor a silenced shop.
 */
export function threadableMessageId(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = threadableMessageIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const staffReplySchema = z.object({
  kind: z.literal("staff_reply"),
  replyId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(500),
  body: z.string().trim().min(1).max(REPLY_BODY_MAX_LENGTH),
  /**
   * The diver's own `Message-ID`, angle brackets included, when their mail
   * carried one — and the one field on any kind that becomes a **raw mail
   * header** (`In-Reply-To`/`References`, `src/lib/messages/notifications/ses.ts`).
   *
   * It arrives from an unauthenticated sender, so it is refused here unless it
   * is a single line of printable text: a control character in a header value
   * is how a header injection starts, and the check belongs at the schema
   * every send passes through rather than at the one call site that happens to
   * populate it today.
   */
  inReplyTo: threadableMessageIdSchema.optional(),
});

/**
 * **The Monday email** (market audit item 51): one shop's week, sent to its
 * owner — and to any other staffer who asked for it — as service mail. H-20260724-channel-sends-booking-waiver's
 * transactional basis covers it: the recipient is the shop's own staff, the
 * content is the shop's own operation, and nothing in it sells anything.
 *
 * Every section is a count plus the staff page it opens, decided by
 * `weeklyDigestSections` (`src/lib/reports/weekly-digest.ts`); a section with nothing
 * to say never reaches this payload, and an empty list never sends.
 *
 * `turnOffUrl` is the one-click way out (`/unsubscribe/<token>`), and is
 * deliberately **not** named `unsubscribeUrl`: that field is what marks a kind
 * as commercial (`withPostalFooter`, `src/lib/messages/notifications/render.ts`), and
 * this one is not. The SES adapter still lifts it into the RFC 8058
 * `List-Unsubscribe` pair, because a mail client's own "stop these" button is
 * the cheapest way out of any recurring message.
 */
/** A person's or departure's name as the Monday email lists it. */
const digestName = z.string().trim().min(1).max(200);

const weeklyDigestSectionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("last_week"),
    bookingsMade: z.number().int().min(0),
    departures: z.number().int().min(0),
    seatsFilled: z.number().int().min(0),
    seats: z.number().int().min(0),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("money"),
    revenueCents: z.number().int(),
    /** The same week a year before (fifth loop, item 29); absent on an older payload. */
    lastYearRevenueCents: z.number().int().nullable().optional(),
    tipsCents: z.number().int().min(0),
    owed: z.object({
      orderCents: z.number().int().min(0),
      orderCount: z.number().int().min(0),
      seatCents: z.number().int().min(0),
      seatCount: z.number().int().min(0),
    }),
    currency: z.string().trim().min(3).max(3),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("this_week"),
    departures: z.number().int().min(1),
    seatsFilled: z.number().int().min(0),
    seats: z.number().int().min(0),
    url: z.url().max(2_000),
    /**
     * The week's emptiest boat no deal has gone out for, and the trip's deal
     * form (fifth loop, item 29); absent on an older payload.
     */
    weakest: z
      .object({
        title: z.string().trim().min(1).max(200),
        startsAt: z.date(),
        booked: z.number().int().min(0),
        capacity: z.number().int().min(1),
        url: z.url().max(2_000),
      })
      .nullable()
      .optional(),
  }),
  z.object({
    kind: z.literal("waivers"),
    divers: z.number().int().min(1),
    departures: z.number().int().min(1),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("reviews"),
    received: z.number().int().min(0),
    awaitingModeration: z.number().int().min(0),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("date_requests"),
    waiting: z.number().int().min(1),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("overdue"),
    count: z.number().int().min(1),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("safety"),
    openRollCalls: z.number().int().min(0),
    uncrewed: z.number().int().min(0),
    incidents: z.number().int().min(0),
    url: z.url().max(2_000),
  }),
  z.object({
    kind: z.literal("gear_service"),
    due: z.number().int().min(1),
    url: z.url().max(2_000),
  }),
  z.object({
    /**
     * Last week's emergency reads of a diver's medical alert (issue #2990),
     * Reports grade only: who opened whose alert, for which departure, when.
     * Names, never the alert's words.
     */
    kind: z.literal("emergency_reads"),
    /** Every read last week, however many are listed (domain review 1, S1). */
    total: z.number().int().min(1),
    /** Who opened how many, most first; a blank name is `null`, said as "a staffer". */
    byReader: z
      .array(
        z.object({
          reader: digestName.nullable(),
          count: z.number().int().min(1),
        }),
      )
      .min(1)
      .max(EMERGENCY_READERS_LISTED),
    /**
     * The first of them, oldest first; the email says how many more. A blank
     * name is `null` and said as "a diver", "a staffer" or "a departure", so
     * one malformed trail line never fails the owner's email (security L3).
     */
    reads: z
      .array(
        z.object({
          diver: digestName.nullable(),
          departureTitle: digestName.nullable(),
          departureStartsAt: z.date(),
          reader: digestName.nullable(),
          at: z.date(),
        }),
      )
      .min(1)
      .max(EMERGENCY_READS_LISTED),
    url: z.url().max(2_000),
  }),
]);

export type WeeklyDigestEmailSection = z.infer<typeof weeklyDigestSectionSchema>;

export const weeklyDigestSchema = z.object({
  kind: z.literal("weekly_digest"),
  /** Absent only on payloads queued before report-prepared time was recorded. */
  preparedAt: z.iso.datetime().optional(),
  shopId: z.uuid(),
  /** The recipient — what keys one email per person per week. */
  personId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(100),
  /** This week's shop-local Monday. */
  weekOf: calendarDateSchema,
  lastWeekFrom: calendarDateSchema,
  lastWeekTo: calendarDateSchema,
  thisWeekFrom: calendarDateSchema,
  thisWeekTo: calendarDateSchema,
  // One of each kind at most (`weeklyDigestSections`), so the cap is the count of kinds.
  sections: z.array(weeklyDigestSectionSchema).min(1).max(10),
  /**
   * Claude's opening sentences (the `monday` assist), each about one of the
   * sections above and linked to that section's page. Absent while assists are
   * dark, and the email reads exactly as it did.
   */
  read: z
    .array(z.object({ section: z.string().max(40), text: z.string().trim().min(1).max(280) }))
    .max(3)
    .optional(),
  /** The recipient's own email settings, where the toggle lives. */
  settingsUrl: z.url().max(2_000),
  /** The one-click opt-out — see the docblock above for why it is not `unsubscribeUrl`. */
  turnOffUrl: z.url().max(2_000),
});
