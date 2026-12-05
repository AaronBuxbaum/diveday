import { z } from "zod";
import { DEMO_ROLE_IDS } from "@/lib/demo/demo-roles";
import { ALERTING_LEVELS, CEILING_UNITS, COST_PROVIDERS } from "@/lib/platform/cost-guardrails";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import {
  isSingleLineText,
  SETUP_CURRENT_SYSTEMS,
  SETUP_PHONE_MAX,
  SETUP_TEXT_MAX,
} from "@/lib/shop-setup/setup-requests";
import { COURSE_INQUIRY_EXPERIENCE } from "@/lib/training/course-inquiry";
import { calendarDateSchema, emailAddressSchema, localeSchema } from "./kind-fields";

// Account-lifecycle mail (20260725-account-lifecycle-emails): no bookingId,
// so these are structurally excluded from TrackedNotification
// (src/db/messages/notifications/) exactly like seat_offer_commercial already is —
// there's no shop-facing delivery issue to surface for an account's own
// welcome/verify/reset mail.
export const welcomeSchema = z.object({
  kind: z.literal("welcome"),
  userAccountId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  ownerName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  signInUrl: z.url().max(2_000),
});

/**
 * **One kind for "confirm this address"**, whoever the address belongs to.
 * `purpose` says whose: `account` is an owner proving the address on their
 * login (plain DiveDay, greeted by name); `shop_contact` is the front desk
 * proving the address that becomes Reply-To on diver mail (issue #1288);
 * `shore_alert` is the shore contact agreeing to hear roll-call alerts (H-20261014-stale-roll-call-recipients).
 * The last two go to the shop, in the shop's language, branded as the shop only for `shore_alert`; `shop_contact` goes out as plain DiveDay (`shop-voice.ts`).
 * The fields are the same across all three; only the name the copy uses
 * differs, and the schema holds each purpose to exactly its own.
 */
const addressConfirmationBase = {
  kind: z.literal("address_confirmation"),
  shopId: z.uuid(),
  tokenId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  confirmUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
};

export const addressConfirmationSchema = z.discriminatedUnion("purpose", [
  z.object({
    ...addressConfirmationBase,
    purpose: z.literal("account"),
    userAccountId: z.uuid(),
    ownerName: z.string().trim().min(1).max(120),
  }),
  z.object({
    ...addressConfirmationBase,
    purpose: z.enum(["shop_contact", "shore_alert"]),
    shopName: z.string().trim().min(1).max(120),
  }),
]);

export const magicSignInRequestSchema = z.object({
  kind: z.literal("magic_sign_in_request"),
  userAccountId: z.uuid(),
  tokenId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  ownerName: z.string().trim().min(1).max(120),
  signInUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

/**
 * A diver's emailed sign-in link for one shop (ADR 20261125-diver-sign-in):
 * sent to the address on the person row it names, never to one typed.
 */
export const diverSignInRequestSchema = z.object({
  kind: z.literal("diver_sign_in_request"),
  personId: z.uuid(),
  tokenId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  signInUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

export const passwordResetRequestSchema = z.object({
  kind: z.literal("password_reset_request"),
  userAccountId: z.uuid(),
  tokenId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  ownerName: z.string().trim().min(1).max(120),
  resetUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

// A staff invite (20260726-staff-invite-accounts): no bookingId, account-scoped
// like welcome/address_confirmation/password_reset_request above.
export const staffInviteSchema = z.object({
  kind: z.literal("staff_invite"),
  userAccountId: z.uuid(),
  tokenId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  inviteeName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  inviterName: z.string().trim().min(1).max(120),
  roleLabels: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
  inviteUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

// Internal signal, not account-lifecycle mail (docs ADR 20260727-operational-alerts): fires once
// per new shop so the founder learns about signups without watching a dashboard. No bookingId,
// structurally excluded from TrackedNotification exactly like welcome/staff_invite above.
export const newAccountAlertSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("new_account"),
  userAccountId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  ownerName: z.string().trim().min(1).max(120),
  ownerEmail: emailAddressSchema,
  shopName: z.string().trim().min(1).max(120),
  shopSlug: z.string().trim().min(1).max(120),
  /** The name matched the brand and trust-word list: its mail is sent as plain DiveDay until cleared (#2450). */
  nameFlagged: z.literal(true).optional(),
});

/**
 * The other half of the funnel the `new_account` operator alert closes: somebody tried the
 * live demo (docs ADR 20260805-demo-try-alerts). Internal, English, founder-only
 * — same shape of signal, same mailbox, no locale.
 *
 * **Carries no identity, by construction.** The visitor is anonymous — no
 * account, no session, nothing they typed — so the only fields here are the
 * throwaway shop the demo minted, which role's view they picked, and the
 * marketing tag that sent them. No IP, no user agent, no referrer beyond the
 * closed `FunnelSource` registry. `shopId` is the minted demo's own row, which
 * `queueRetry` needs for its non-null FK and the 7-day reaper already deletes
 * alongside every other `notification_send_queue` row it owns.
 */
export const demoStartedAlertSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("demo_started"),
  shopId: z.uuid(),
  to: emailAddressSchema,
  /** The minted demo shop's slug — unique per entry, which is what keys the send. */
  shopSlug: z.string().trim().min(1).max(120),
  role: z.enum(DEMO_ROLE_IDS),
  /** A `FunnelSource` already clamped to the registry by `eventSource`, or "unknown". */
  source: z.string().trim().min(1).max(60),
});

/**
 * Somebody is using a preview built for their shop (ADR 20261116-demo-previews):
 * the founder alert for the one outreach signal that is a person. Sent once per
 * preview, on the first real input inside its demo shop, never on a fetch of
 * the link (a mail scanner does that) and never on the open alone.
 *
 * Names a business, never a person: the prospect's shop name is what the
 * founder typed when the preview was built. `shopId` is the minted demo's own
 * row, for the reason `demoStartedAlertSchema` gives.
 */
export const previewActiveAlertSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("preview_active"),
  shopId: z.uuid(),
  to: emailAddressSchema,
  /** The preview's row id, which is what keys the send. */
  previewId: z.uuid(),
  prospectName: z.string().trim().min(1).max(120),
  shopSlug: z.string().trim().min(1).max(120),
  /** How many times the link's page was requested, scanners included. */
  fetchCount: z.number().int().min(0),
  /** How many times a browser entered the shop from the link. */
  openCount: z.number().int().min(0),
});

/**
 * A provider ceiling this deployment is approaching or past (docs ADR
 * 20260806-provider-usage-guardrails). The third founder-only alert, on the
 * same SES pipeline and in the same inbox as the two above — English, no
 * locale, nobody to address.
 *
 * **The only kind with no `shopId`, and the reason is structural rather than
 * an oversight.** Every other notification is about one tenant's booking,
 * diver, or account; this one is about the platform's Vercel bill. There is no
 * shop it belongs to, so it also never rides `sendNotification` — that path
 * enqueues a retryable failure into `notification_send_queue`, whose `shop_id`
 * is a non-null FK. This kind goes through `notify()` instead: one attempt, no
 * durable retry, and a failed send shows up as the cron's own non-ok Sentry
 * check-in rather than as a queued row nobody owns. A cost warning that is a
 * day late is not the failure worth building a tenant-scoped retry around.
 *
 * Everything here is a number or a machine key. The words are chosen in
 * `./email.ts`, and every value is escaped there anyway.
 */
export const usageCeilingAlertSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("usage_ceiling"),
  to: emailAddressSchema,
  /** `CostCeiling.id` from `@/lib/platform/cost-guardrails` — also what keys the alert. */
  ceilingId: z.string().trim().min(1).max(60),
  provider: z.enum(COST_PROVIDERS),
  metric: z.string().trim().min(1).max(60),
  unit: z.enum(CEILING_UNITS),
  level: z.enum(ALERTING_LEVELS),
  /** What the period the sample belongs to is called, e.g. `2026-08`. */
  periodKey: z.string().trim().min(1).max(20),
  value: z.number().finite().nonnegative(),
  ceiling: z.number().finite().positive(),
  /** Whole percent of the ceiling, pre-rounded so the body does no arithmetic. */
  percent: z.number().int().min(0),
  /** What the provider does at this ceiling: bills, suspends, or silently drops. */
  overflow: z.enum(["bills_overage", "suspends", "drops"]),
});

/**
 * A shop asked to be set up through `/get-set-up` (ADR
 * 20261007-setup-request-form). Mailed to DiveDay's onboarding inbox, English
 * like the founder alerts above: it is read by DiveDay, not by the shop.
 *
 * **It carries the requester's contact details** — that is the whole point of
 * it — so `notificationSubjectEmail` names `contactEmail` for the erasure
 * sweep. It goes through `notify()` with no shop to queue a retry against;
 * the row in `setup_requests` is the durable copy, and its `notified_at`
 * stays null when this send fails so the founder digest can say so.
 */
/**
 * One answer a stranger typed, bound for the alert's subject or body: the same
 * single-line rule the form's parser applies, held again here so the mail
 * refuses a line break or a bidi override even from a caller that skipped it.
 */
const setupAnswerSchema = (max: number) =>
  z.string().trim().min(1).max(max).refine(isSingleLineText, "unsafe character");

export const setupRequestAlertSchema = z.object({
  kind: z.literal("operator_alert"),
  event: z.literal("setup_request"),
  setupRequestId: z.uuid(),
  to: emailAddressSchema,
  shopName: setupAnswerSchema(SETUP_TEXT_MAX),
  region: setupAnswerSchema(SETUP_TEXT_MAX),
  runsBoat: z.boolean(),
  runsShore: z.boolean().optional(),
  runsPool: z.boolean().optional(),
  currentSystem: z.enum(SETUP_CURRENT_SYSTEMS).optional(),
  /** Which system, as a switching guide's slug, when the requester named one. */
  currentSystemGuide: z
    .string()
    .refine((slug) => getMigrationGuide(slug) !== null, "unknown guide")
    .optional(),
  contactName: setupAnswerSchema(SETUP_TEXT_MAX),
  contactEmail: emailAddressSchema,
  contactPhone: setupAnswerSchema(SETUP_PHONE_MAX).optional(),
  /** A `FunnelSource` clamped by `eventSource`, or "unknown". */
  source: z.string().trim().min(1).max(60),
  /** The language the reader filled the form in. */
  requestLocale: z.string().trim().min(2).max(10),
  /**
   * The single-use link that opens `/onboard` for this request's shop (ADR
   * 20261009-single-use-setup-links), and when it stops working. Absent when
   * no link could be minted or the deployment has no public origin.
   */
  setupUrl: z.url().max(2_000).optional(),
  setupUrlExpiresAt: z.coerce.date().optional(),
});

// The shop's own inbox learns about an interest the moment the diver submits the
// public course-page composer (docs/product/archive/ux-personas-20260730-findings.md
// task 7) — carries the interest id so a retried send can't double
// up, exactly like waiver_request keys off its own row.
export const interestReceivedSchema = z.object({
  kind: z.literal("interest_received"),
  interestId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  courseTitle: z.string().trim().min(1).max(200),
  inquirerName: z.string().trim().min(1).max(120).optional(),
  inquirerEmail: emailAddressSchema.optional(),
  inquirerPhone: z.string().trim().min(1).max(30).optional(),
  experience: z.enum(COURSE_INQUIRY_EXPERIENCE).optional(),
  timing: z.string().trim().min(1).max(200).optional(),
  // The dates the diver actually named, which is the fact that decides whether
  // a boat goes up — carried here as calendar dates rather than folded into
  // `timing`'s free text, so the mail can render them in the shop's own locale.
  preferredDate: calendarDateSchema.optional(),
  alternateDate: calendarDateSchema.optional(),
  dateFlexible: z.boolean().optional(),
  divers: z.number().int().min(1).max(12).optional(),
  message: z.string().trim().min(1).max(1500).optional(),
});

export const passwordChangedSchema = z.object({
  kind: z.literal("password_changed"),
  userAccountId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  ownerName: z.string().trim().min(1).max(120),
  forgotPasswordUrl: z.url().max(2_000).optional(),
  /** Distinguishes each change as its own send — a second reset is a fresh event, not a duplicate. */
  changedAt: z.date(),
});
