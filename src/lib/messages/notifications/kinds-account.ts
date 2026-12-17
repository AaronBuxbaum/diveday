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

// Account-lifecycle mail (ADR 20260725-account-lifecycle-emails): no bookingId, so never tracked.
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
 * One kind for "confirm this address"; `purpose` says whose: `account` (owner login), `shop_contact`
 * (front desk Reply-To) or `shore_alert` (H-20261014-stale-roll-call-recipients). Only `shore_alert`
 * is shop-branded (`shop-voice.ts`); the schema holds each purpose to its own fields.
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

/** A diver's emailed sign-in link (ADR 20261125-diver-sign-in), sent only to the address on the person row. */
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

// A staff invite (ADR 20260726-staff-invite-accounts): account-scoped, no bookingId.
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

// Founder signal on each new shop (ADR 20260727-operational-alerts); no bookingId.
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
  /** The name matched the brand and trust-word list: its mail is sent as plain DiveDay until cleared. */
  nameFlagged: z.literal(true).optional(),
});

/**
 * Somebody tried the live demo (ADR 20260805-demo-try-alerts): founder-only, English. Carries no
 * identity: the minted demo shop, the role, and a registry-clamped source; `shopId` is for the queue FK.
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
 * Somebody is using a preview built for their shop (ADR 20261116-demo-previews), once, on the first
 * real input (never a fetch: scanners). Names a business, never a person.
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
 * A provider ceiling approaching or past (ADR 20260806-provider-usage-guardrails), founder-only. The
 * only kind with no `shopId`, so it goes through `notify()` with no durable retry. Numbers and keys only.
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
 * A setup request (ADR 20261007-setup-request-form) to DiveDay's onboarding inbox, carrying the
 * requester's contact (`notificationSubjectEmail` names it for erasure). One typed answer: single-line,
 * refusing line breaks and bidi overrides even from a caller that skipped the parser.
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
  /** The single-use `/onboard` link (ADR 20261009-single-use-setup-links) and its expiry; absent if none. */
  setupUrl: z.url().max(2_000).optional(),
  setupUrlExpiresAt: z.coerce.date().optional(),
});

// The shop's inbox learns of a course-page interest at once; the interest id keys the send.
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
  // Calendar dates, not folded into `timing`, so the mail renders them in the shop's locale.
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
