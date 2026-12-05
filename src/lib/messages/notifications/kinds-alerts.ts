import { z } from "zod";
import { MAX_COURSE_DIVES } from "@/lib/trips/trip-dive-limits";
import { emailAddressSchema, localeSchema, tripTitleSchema } from "./kind-fields";

/**
 * **A roll call still open after the boat should be home** (batch 6, item 6;
 * `sendStaleRollCallAlerts`, src/features/boarding/roll-call-alerts/store.ts). Staff safety mail
 * to the shop's owners, once per departure.
 *
 * **Counts and a link, never names.** Who is unaccounted for stays behind the
 * manifest's sign-in: the mail lands in a personal inbox that may sit on a
 * shared phone. `missing` says a crew member recorded somebody not back
 * aboard, which changes the words, not the payload's reach.
 *
 * Not queued (`notificationIsQueueable`): an alert that arrives hours late,
 * after the count closed, says something false.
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
  /**
   * The two counts, summed across the departure's diver and crew rows (EAP
   * review on H-20261014-stale-roll-call-recipients): people recorded not back aboard, and people with no
   * result yet. Never one number that could mean either.
   */
  notBackAboard: z.number().int().min(0).max(10_000),
  awaiting: z.number().int().min(0).max(10_000),
  /** When the boat was due back (the departure's end), said in the shop's zone. */
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  rollCallUrl: z.url().max(2_000),
  alertedAt: z.date(),
});

/**
 * **How it went** (glossary; `sendDueHowItWentEmails`,
 * src/features/day/how-it-went/email.ts): one email to each owner who wants
 * it, once per departure, a few hours after the boat was due back. Staff
 * operational mail on the desk-ping footing: no unsubscribe, and `settingsUrl`
 * is the way out.
 *
 * **A link, never names or counts.** The page behind the sign-in says who
 * signed, who was sorted and every head count; the mail lands in a personal
 * inbox that may sit on a shared phone.
 *
 * `sentAt` is the claim on `trips.how_it_went_sent_at`. Not queued
 * (`notificationIsQueueable`): a failed send releases the claim, and the next
 * hourly pass tries again.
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
 * **A filed incident report of kind "missing diver"** (H-20261016-missing-diver-report-alerts, decided
 * 2026-10-16; `sendMissingDiverAlerts`, src/db/boarding/missing-diver-alerts.ts). Staff
 * safety mail to each of the shop's owners at once, once per report: whoever
 * filed it chose "missing diver" on purpose, so the shop does not wait for the
 * roll call to go stale.
 *
 * **The fact and a link, never the report.** The mail lands in a personal
 * inbox that may sit on a shared phone: it says that a missing diver was
 * reported on this departure and when, and links the report behind the staff
 * sign-in. No name, no severity, no word of what happened (the report is
 * personal and medical data).
 *
 * Not queued (`notificationIsQueueable`): an alert that arrives late says
 * something the crew already acted on. Carries `incidentReportId`, never
 * `bookingId`, so the delivery is not tracked against a booking.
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

/**
 * **The all-clear after a missing-diver alert** (issue #2694, decided by Aaron
 * 2026-10-17; `sendMissingDiverAllClear`, src/db/boarding/missing-diver-alerts.ts): the
 * diver reported missing on this departure was found. One quiet email to each
 * owner, at most once per report, and no push. The fact, when, and the
 * report's link behind the staff sign-in; nobody named.
 */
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
 * **The same alert, to the shop's shore contact** (H-20261014-stale-roll-call-recipients, decided 2026-10-15).
 * Addressed to somebody outside the shop's accounts, so it carries less than
 * the owners' copy: no person, no link behind a staff sign-in, and no name of
 * anybody aboard. The shop and its phone, the departure, the dive, the two
 * counts, when the boat was due back and when this was sent. Sent only to an
 * address with a recorded consent, from the save (#4060)
 * (`shoreAlertRecipient`, `src/lib/safety/shore-alert-contact.ts`).
 *
 * `stopUrl` is the one link: `/unsubscribe/<token>`, which takes the address
 * off the shop. Not named `unsubscribeUrl`, which would mark the kind
 * commercial (`withPostalFooter`); the SES adapter lifts it into the
 * `List-Unsubscribe` pair all the same.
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

/**
 * **The shore contact stopped the alerts themselves** (H-20261014-stale-roll-call-recipients re-review): one
 * email to each owner with an active login when a stop link took the address
 * off the shop, so the shop learns its shore contact is gone. Staff
 * operational mail, from DiveDay; the address that stopped is never in it.
 */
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
