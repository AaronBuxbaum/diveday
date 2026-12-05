import { z } from "zod";
import { DIVER_EMAIL_MAX } from "@/lib/people/person-fields";
import { SHOP_MILESTONES } from "@/lib/reports/founder-metrics";
import { isValidCalendarDate } from "@/lib/time/calendar-date";

// The same address and date shapes as every other kind in `kinds.ts`.
const emailAddressSchema = z.email().max(DIVER_EMAIL_MAX);
const calendarDateSchema = z.string().refine(isValidCalendarDate);

const sourceCountSchema = z.object({
  source: z.string().trim().min(1).max(60),
  count: z.number().int().positive(),
});

/**
 * The founder's Monday digest (ADR 20261007-founder-metrics): last week's north
 * star, the funnel by source, and the shops that have stalled between
 * activation steps. Founder-only and English, with no shop to queue against,
 * so it rides `notify()` like the `usage_ceiling` operator alert. Counts, funnel tags and
 * shop names — no diver and no requester appears in it.
 */
export const founderDigestSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("founder_digest"),
  to: emailAddressSchema,
  weekStart: calendarDateSchema,
  weekEnd: calendarDateSchema,
  diveDays: z.number().int().nonnegative(),
  diveDayShops: z.number().int().nonnegative(),
  demoEntries: z.array(sourceCountSchema).max(200),
  setupRequests: z.array(sourceCountSchema).max(200),
  unnotifiedSetupRequests: z.number().int().nonnegative(),
  /** Last week's replies sent from a Claude draft, by how much of the draft went out. */
  inboxDrafts: z.object({
    used: z.number().int().nonnegative(),
    edited: z.number().int().nonnegative(),
    discarded: z.number().int().nonnegative(),
  }),
  stalls: z
    .array(
      z.object({
        shopName: z.string().trim().min(1).max(120),
        shopSlug: z.string().trim().min(1).max(120),
        lastReached: z.enum(SHOP_MILESTONES),
        since: calendarDateSchema,
        waitingFor: z.enum(SHOP_MILESTONES),
      }),
    )
    .max(500),
  /**
   * Last week's bounces and complaints (`email_bounces`), newest first: the
   * address (masked when rendered), why, which email, the shop and who sent it. `total` counts them
   * all; `lines` is the first fifty.
   */
  bounces: z.object({
    total: z.number().int().nonnegative(),
    lines: z
      .array(
        z.object({
          occurredAt: z.date(),
          event: z.enum(["bounce", "complaint"]),
          recipient: z.string().trim().min(1).max(320),
          bounceType: z.string().max(120).nullable(),
          bounceSubType: z.string().max(120).nullable(),
          smtpStatus: z.string().max(40).nullable(),
          complaintType: z.string().max(120).nullable(),
          kind: z.string().max(120).nullable(),
          purpose: z.string().max(120).nullable(),
          shopName: z.string().max(120).nullable(),
          shopSlug: z.string().max(120).nullable(),
          sentByName: z.string().max(200).nullable(),
        }),
      )
      .max(50),
  }),
});
