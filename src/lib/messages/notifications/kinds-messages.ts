import { z } from "zod";
import { REPLY_BODY_MAX_LENGTH } from "@/lib/messages/inbox";
import { emailSchema } from "@/lib/people/person-fields";
import { EMERGENCY_READERS_LISTED, EMERGENCY_READS_LISTED } from "@/lib/reports/weekly-digest";
import { calendarDateSchema, localeSchema } from "./kind-fields";

/**
 * Reply-To and the postal address (ADR 20260902-sender-standards-for-ses), resolved from the shop row at
 * send time: a reply reaches the front desk, and a commercial send names a postal address (16 CFR 316.2).
 * Neither is guessed when missing.
 */
/**
 * A staffer's emailed reply (ADR 20260907-two-way-inbox); adds only `In-Reply-To`/`References`.
 * `replyId` is minted before the send, so the key is stable across retries.
 */
/** The rules a stored `Message-ID` must clear to thread a reply; callers ask `threadableMessageId`, never restate it. */
const threadableMessageIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(998)
  .refine((value) => !/\p{Cc}/u.test(value));

/** The stored `Message-ID` if it can thread a reply, else `undefined`: the mail still goes, unthreaded. */
export function threadableMessageId(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = threadableMessageIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const staffReplySchema = z.object({
  kind: z.literal("staff_reply"),
  replyId: z.uuid(),
  shopId: z.uuid(),
  to: emailSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(500),
  body: z.string().trim().min(1).max(REPLY_BODY_MAX_LENGTH),
  /**
   * The diver's `Message-ID`, which becomes a raw mail header (`ses.ts`). From an unauthenticated
   * sender, so only single-line printable text passes: a control character starts header injection.
   */
  inReplyTo: threadableMessageIdSchema.optional(),
});

/**
 * The Monday email: one shop's week to its staff, service mail (H-20260724-channel-sends-booking-waiver).
 * Sections come from `weeklyDigestSections`; an empty list never sends. `turnOffUrl` is deliberately
 * not `unsubscribeUrl` (which marks commercial mail), though SES still sets `List-Unsubscribe`.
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
    /** The same week a year before; absent on an older payload. */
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
    /** The week's emptiest boat with no deal out, and its deal form; absent on older payloads. */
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
    /** Last week's emergency medical-alert reads (Reports grade): names, never the alert's words. */
    kind: z.literal("emergency_reads"),
    /** Every read last week, however many are listed. */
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
    /** The first of them, oldest first; a blank name is `null`, so one malformed line never fails the email. */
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
  to: emailSchema,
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
  /** Claude's opening sentences (the `monday` assist); absent while assists are dark. */
  read: z
    .array(z.object({ section: z.string().max(40), text: z.string().trim().min(1).max(280) }))
    .max(3)
    .optional(),
  /** The recipient's own email settings, where the toggle lives. */
  settingsUrl: z.url().max(2_000),
  /** The one-click opt-out; not `unsubscribeUrl`, see above. */
  turnOffUrl: z.url().max(2_000),
});
