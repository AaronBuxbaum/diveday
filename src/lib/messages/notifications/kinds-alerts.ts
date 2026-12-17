import { z } from "zod";
import { MAX_COURSE_DIVES } from "@/lib/trips/trip-dive-limits";
import { emailAddressSchema, localeSchema, tripTitleSchema } from "./kind-fields";

/**
 * A roll call still open after the boat should be home (`sendStaleRollCallAlerts`): staff safety mail
 * to owners, once per departure. Counts and a link, never names (shared phones). Not queued: a late
 * alert says something false.
 */
export const rollCallStaleSchema = z.object({
  kind: z.literal("roll_call_stale"),
  shopId: z.uuid(),
  personId: z.uuid(),
  tripId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  /** The after-dive checkpoint that is open, up to the course-session limit. */
  diveNumber: z.number().int().min(1).max(MAX_COURSE_DIVES),
  /** Not back aboard and no result yet, summed over divers and crew; never one ambiguous number. */
  notBackAboard: z.number().int().min(0).max(10_000),
  awaiting: z.number().int().min(0).max(10_000),
  /** When the boat was due back (the departure's end), said in the shop's zone. */
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  rollCallUrl: z.url().max(2_000),
  alertedAt: z.date(),
});

/**
 * How it went (`sendDueHowItWentEmails`): one email per opted-in owner per departure, a link and never
 * names or counts. `sentAt` claims `trips.how_it_went_sent_at`; not queued, a failure releases the claim.
 */
export const howItWentSchema = z.object({
  kind: z.literal("how_it_went"),
  shopId: z.uuid(),
  personId: z.uuid(),
  tripId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  /** When the departure left, said in the shop's zone. */
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  pageUrl: z.url().max(2_000),
  settingsUrl: z.url().max(2_000),
  sentAt: z.date(),
});

/**
 * A filed "missing diver" report (H-20261016-missing-diver-report-alerts, `sendMissingDiverAlerts`):
 * staff safety mail to every owner at once. The fact and a link, never the report (personal and medical
 * data). Not queued; `incidentReportId`, never `bookingId`.
 */
export const incidentMissingDiverSchema = z.object({
  kind: z.literal("incident_missing_diver"),
  shopId: z.uuid(),
  personId: z.uuid(),
  tripId: z.uuid(),
  incidentReportId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  /** When it happened, per the report: said in the shop's zone. */
  reportedAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  reportUrl: z.url().max(2_000),
  /** The shop's emergency reference, behind the same sign-in. */
  emergencyUrl: z.url().max(2_000),
});

/** The all-clear after a missing-diver alert: once per report per owner, no push, nobody named. */
export const incidentMissingDiverFoundSchema = z.object({
  kind: z.literal("incident_missing_diver_found"),
  shopId: z.uuid(),
  personId: z.uuid(),
  tripId: z.uuid(),
  incidentReportId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  /** When the crew marked the diver found: said in the shop's zone. */
  foundAt: z.date(),
  /** Others on this departure still reported missing: a count, never a name. */
  stillMissing: z.number().int().min(0).max(500),
  timezone: z.string().trim().min(1).max(100),
  reportUrl: z.url().max(2_000),
});

/**
 * The same alert to the shop's shore contact (H-20261014-stale-roll-call-recipients), outside the shop's
 * accounts: no person, no staff link, no names; only with recorded consent (`shoreAlertRecipient`).
 * `stopUrl` is not `unsubscribeUrl` (not commercial); SES still sets `List-Unsubscribe`.
 */
export const rollCallStaleShoreSchema = z.object({
  kind: z.literal("roll_call_stale_shore"),
  shopId: z.uuid(),
  tripId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  /** The shop's own phone, when it has one on file: who to call first. */
  shopPhone: z.string().trim().min(1).max(60).nullable(),
  tripTitle: tripTitleSchema,
  diveNumber: z.number().int().min(1).max(MAX_COURSE_DIVES),
  notBackAboard: z.number().int().min(0).max(10_000),
  awaiting: z.number().int().min(0).max(10_000),
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** When this pass ran: the email says when it was true. */
  alertedAt: z.date(),
  stopUrl: z.url().max(2_000),
});

/** The shore contact stopped the alerts: one email per owner; the address is never in it. */
export const shoreAlertStoppedSchema = z.object({
  kind: z.literal("shore_alert_stopped"),
  shopId: z.uuid(),
  personId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  settingsUrl: z.url().max(2_000),
  /** When the link was used: one email per owner per stop. */
  stoppedAt: z.date(),
});
