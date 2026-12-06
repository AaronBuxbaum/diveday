import { configuredValue } from "@/lib/platform/configured";
import type { Notification } from "./kinds";
import { notificationSchema } from "./kinds";
import {
  disabledNotificationProvider,
  type NotificationDelivery,
  type NotificationEnvironment,
  type NotificationProvider,
} from "./provider";
import type { SesProviderOptions } from "./ses";
import { DEFAULT_SENDER, formatSender, sesConfigSchema, sesNotificationProvider } from "./ses";

/**
 * Outbound notifications — the public surface.
 *
 * `notify` is the only application entry point for sending one, and everything
 * else here exists to serve it. Booking, waiver, and account flows import
 * `@/lib/messages/notifications` and nothing deeper, so they stay testable with no email
 * credentials at all: with SES unconfigured the provider degrades to
 * "not_configured" rather than throwing.
 *
 * | Module | What lives there |
 * | --- | --- |
 * | `./kinds.ts` | every notification kind as a zod schema, and its idempotency key |
 * | `./render.ts` | which email body each kind renders to |
 * | `./provider.ts` | the provider seam: delivery outcomes, reserved-recipient refusal, the disabled provider |
 * | `./ses.ts` | the AWS SES adapter — the only vendor-specific code |
 * | `./app-url.ts` | `APP_HOST` validation, the origin every bearer-token link is built from |
 * | `./email.ts` | the message bodies themselves |
 *
 * The other channels are their own modules: `./sms.ts`, `./whatsapp.ts`, and
 * `./courtesy.ts` (which picks between them). What a new caller outside this
 * directory needs of them is re-exported at the foot of this file, so it comes
 * through the door (rule 5 of `scripts/check-architecture.mjs`).
 */

/**
 * The only application entry point for an outbound notification. Provider
 * details stay here so booking and waiver flows remain testable without email
 * credentials (ADR 20260803-ses-sole-email-provider).
 */
export async function notify(
  input: Notification,
  provider = notificationProviderFromEnvironment(),
  options?: { signal?: AbortSignal },
): Promise<NotificationDelivery> {
  const notification = notificationSchema.parse(input);
  return options?.signal
    ? provider.send(notification, { signal: options.signal })
    : provider.send(notification);
}

/**
 * SES is the only email provider (ADR 20260803-ses-sole-email-provider,
 * superseding 20260802-ses-adapter-and-webhook's opt-in `EMAIL_PROVIDER=ses`
 * flag). Missing or invalid SES credentials fall back to
 * `disabledNotificationProvider` rather than throwing, so a booking or waiver
 * flow degrades to "email not configured" instead of failing outright.
 */
export function notificationProviderFromEnvironment(
  env: NotificationEnvironment = process.env,
  sesProviderOptions: SesProviderOptions = {},
): NotificationProvider {
  const sender = configuredValue(env.SES_FROM_EMAIL, DEFAULT_SENDER);
  const sesConfig = sesConfigSchema.safeParse({
    region: env.SES_AWS_REGION,
    from: sender ? formatSender(sender) : undefined,
    accessKeyId: env.SES_AWS_ACCESS_KEY_ID,
    secretAccessKey: env.SES_AWS_SECRET_ACCESS_KEY,
  });
  return sesConfig.success
    ? sesNotificationProvider(sesConfig.data, sesProviderOptions)
    : disabledNotificationProvider;
}

export {
  APP_ORIGIN,
  appHost,
  checkPublicHost,
  type PublicHostCheck,
  publicAppUrl,
} from "./app-url";
export { confirmationExtras } from "./confirmation-extras";
export { courseCertifiedText } from "./course-certified";
export {
  type CourtesyChannel,
  type CourtesyDelivery,
  type CourtesyProvider,
  type CourtesyProviders,
  type CourtesyResult,
  type PlainTextProvider,
  sendCourtesyMessage,
} from "./courtesy";
export {
  type DepartureCall,
  type DepartureCallMoney,
  departureCallMoney,
  departureCallText,
} from "./departure-call-text";
export { departureNoteText, lostItemText } from "./desk-notes";
export { wrapEmailHtml } from "./email";
export {
  ACTIONABLE_PROVIDER_STATUSES,
  type ProviderEmailStatus,
  timestampFrom,
} from "./events";
export { inboundEmailDomain } from "./inbound-address";
export { notificationTripTitle, recipientLocale } from "./kind-fields";
export {
  notificationIdempotencyKey,
  notificationIsQueueable,
  notificationSubjectEmail,
  notificationSubjectPhone,
} from "./kind-policy";
export { type Notification, type NotificationSender, notificationSchema } from "./kinds";
export type { CustomerGearPiece } from "./kinds-desk";
export { threadableMessageId, type WeeklyDigestEmailSection } from "./kinds-messages";
export {
  NOTIFICATION_PROVIDER_TIMEOUT_MS,
  type NotificationDelivery,
  type NotificationEnvironment,
  type NotificationProvider,
  notificationProviderSignal,
} from "./provider";
export { recapText } from "./recap-text";
export { reminderForecast } from "./reminder-text";
export { messageFor, reminderTexts } from "./render";
export {
  type ReplyKeywordAnswer,
  type ReplyKeywordDeparture,
  replyKeywordText,
} from "./reply-keyword-text";
export { type RescheduledTextInput, rescheduledText } from "./rescheduled-text";
export { reviveDates } from "./revive-dates";
export { seatConfirmationText } from "./seat-confirmation-text";
export {
  currentSendActor,
  type SendActor,
  scopedSendActor,
  sentByFor,
  withSendActor,
} from "./send-actor";
export {
  deliverableShopContactEmail,
  type ShopSenderSource,
  shopSenderOf,
} from "./sender";
export { type SesEmailClient, type SesProviderOptions, sesNotificationProvider } from "./ses";
export { SES_KIND_TAG, SES_PURPOSE_TAG, SES_SENDER_TAG, SES_SHOP_TAG } from "./ses-tags";
export { fromAddressFor, shopVoiceOf } from "./shop-voice";
export { type SmsProvider, smsProviderFromEnvironment, smsRecipient } from "./sms";
export {
  diverPingPush,
  manifestChangedPush,
  missingDiverPush,
  type StaffPushWords,
  staleRollCallPush,
} from "./staff-push";
export {
  charterQuoteLine,
  interestReplySubject,
  interestReplyText,
  staffReplySubject,
  whatsAppReopenText,
} from "./staff-reply-text";
export { type WaiverLinkTextInput, waiverLinkText } from "./waiver-text";
export {
  isAllowedPushEndpoint,
  sendWebPush,
  type WebPushTarget,
  webPushConfig,
  webPushPublicKey,
} from "./web-push";
export { weeklyDigestQuietWeekEmail } from "./weekly-digest-email";
export {
  DEFAULT_WHATSAPP_TEMPLATE_NAME,
  GRAPH_API_ORIGIN,
  GRAPH_API_VERSION,
  metaLanguageCode,
  type WhatsAppCredentials,
  type WhatsAppProviderOptions,
  type WhatsAppTextSender,
  whatsAppProvider,
  whatsAppRecipient,
  whatsAppTextSender,
} from "./whatsapp";
export { gearServiceDueText, workOrderReadyText } from "./work-order-emails";
