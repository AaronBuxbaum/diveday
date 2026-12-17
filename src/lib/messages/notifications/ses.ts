import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { z } from "zod";
import { log } from "@/lib/platform/log";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { setupReceiptOutcome } from "@/lib/shop-setup/setup-request-receipts";
import { awsProviderErrorInfo } from "./aws-error-info";
import type { Notification } from "./kinds";
import type { NotificationProvider } from "./provider";
import { DEMO_SHOP_HELD_DELIVERY, reservedTestRecipientDelivery } from "./provider";
import { messageFor } from "./render";
import { SES_KIND_TAG, SES_PURPOSE_TAG, SES_SENDER_TAG, SES_SHOP_TAG } from "./ses-tags";
import { fromAddressFor } from "./shop-voice";

/** The AWS SES adapter, DiveDay's sole email provider (ADR 20260803-ses-sole-email-provider). */

/**
 * The verified sender (docs/engineering/ses-email-runbook.md), compiled in: as a dotenv value its
 * quotes reached SES and every send was refused. `SES_FROM_EMAIL` is a self-host override only.
 */
export const DEFAULT_SENDER = "DiveDay <notifications@ses.dive.day>";

export function formatSender(value: string): string {
  // Keep a branded sender; give a bare `notifications@...` the friendly name.
  const sender = value.trim();
  return sender.includes("<") ? sender : `DiveDay <${sender}>`;
}

export type SesConfig = {
  region: string;
  from: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/** The slice of `SESv2Client` this adapter calls, so a test can fake it. */
interface SesEmailClient {
  send(
    command: SendEmailCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{ MessageId?: string }>;
}

export type SesProviderOptions = {
  client?: SesEmailClient;
  /** Unverified setup receipts get one wire attempt and no automatic retry. */
  maxAttempts?: 1 | 2;
};

export const sesConfigSchema = z.object({
  region: z.string().trim().min(1),
  from: z.string().trim().min(3).max(320),
  accessKeyId: z.string().trim().min(1),
  secretAccessKey: z.string().trim().min(1),
});

/** SES retries its modeled throttle exception even when its status is not retryable. */
const SES_THROTTLE_CODES = new Set(["TooManyRequestsException"]);

function sesErrorInfo(error: unknown) {
  return awsProviderErrorInfo(error, SES_THROTTLE_CODES);
}

/**
 * SES via the AWS SDK (ADR 20260802-ses-adapter-and-webhook), which signs and retries throttles and
 * 5xx. SES has no idempotency token, so a timeout racing success can double-send; the queue's
 * `idempotency_key` is the real net. Courtesy kinds carry `unsubscribeUrl` directly
 * (ADR 20260814-checkout-recovery-is-commercial).
 */
function unsubscribeUrlOf(notification: Notification): string | undefined {
  // The Monday email is service mail, but its opt-out still earns the header.
  if (notification.kind === "weekly_digest") return notification.turnOffUrl;
  // As does the shore contact's alert stop link (H-20261014-stale-roll-call-recipients).
  if (notification.kind === "roll_call_stale_shore") return notification.stopUrl;
  // And the bookkeeper's month-end files.
  if (notification.kind === "bookkeeper_month_end") return notification.stopUrl;
  return "unsubscribeUrl" in notification ? notification.unsubscribeUrl : undefined;
}

/**
 * The one-click header target, `/unsubscribe/<token>/one-click` (acts on a bare POST), beside the
 * GET-safe confirm page. It stays under `/unsubscribe` so `CAPABILITY_ROUTE_PREFIXES` redacts the token.
 */
function oneClickUnsubscribeUrl(unsubscribeUrl: string): string | undefined {
  try {
    const url = new URL(unsubscribeUrl);
    if (!url.pathname.startsWith("/unsubscribe/")) return undefined;
    url.pathname = `${url.pathname.replace(/\/$/, "")}/one-click`;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** `In-Reply-To`/`References` (RFC 5322 §3.6.4), only for a reply to mail that had a `Message-ID`. */
function replyThreadHeaders(notification: Notification): { Name: string; Value: string }[] {
  if (notification.kind !== "staff_reply" || !notification.inReplyTo) return [];
  return [
    { Name: "In-Reply-To", Value: notification.inReplyTo },
    { Name: "References", Value: notification.inReplyTo },
  ];
}

/** The month-end files, the one kind with attachments: CSV as UTF-8 bytes. */
function attachmentsOf(notification: Notification) {
  if (notification.kind !== "bookkeeper_month_end") return undefined;
  const encoder = new TextEncoder();
  return notification.attachments.map((file) => ({
    FileName: file.fileName,
    RawContent: encoder.encode(file.content),
    ContentType: "text/csv; charset=utf-8",
    ContentDisposition: "ATTACHMENT" as const,
    ContentTransferEncoding: "BASE64" as const,
  }));
}

/** The second tag of the two kinds that serve several readers (`SES_PURPOSE_TAG`). */
function purposeTagOf(notification: Notification): { Name: string; Value: string }[] {
  if (notification.kind === "address_confirmation") {
    return [{ Name: SES_PURPOSE_TAG, Value: notification.purpose }];
  }
  if (notification.kind === "operator_alert") {
    return [{ Name: SES_PURPOSE_TAG, Value: notification.event }];
  }
  return [];
}

/** See `ses-tags.ts` for why every send is tagged with its shop and kind. */
function emailTagsOf(notification: Notification): { Name: string; Value: string }[] {
  return [
    { Name: SES_KIND_TAG, Value: notification.kind },
    ...("shopId" in notification ? [{ Name: SES_SHOP_TAG, Value: notification.shopId }] : []),
    ...purposeTagOf(notification),
    ...(notification.sender?.sentByPersonId
      ? [{ Name: SES_SENDER_TAG, Value: notification.sender.sentByPersonId }]
      : []),
  ];
}

export function sesNotificationProvider(
  config: SesConfig,
  options: SesProviderOptions = {},
): NotificationProvider {
  const client: SesEmailClient =
    options.client ??
    new SESv2Client({
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
    });
  return {
    async send(notification, providerOptions) {
      // DiveDay's own mail to people with no shop: a set-up receipt, a group list.
      const receipt =
        notification.kind === "setup_request_receipt" || notification.kind === "group_list";
      // A demo shop sends nothing: its addresses were never vouched for.
      if (!receipt && notification.sender?.demoShop === true) return DEMO_SHOP_HELD_DELIVERY;
      const to = notification.to;
      const invalidRecipient = reservedTestRecipientDelivery(to);
      if (invalidRecipient) return invalidRecipient;
      const message = messageFor(notification);
      const unsubscribeUrl = unsubscribeUrlOf(notification);
      const oneClickUrl = unsubscribeUrl && oneClickUnsubscribeUrl(unsubscribeUrl);
      try {
        const result = await client.send(
          new SendEmailCommand({
            FromEmailAddress: receipt ? DEFAULT_SENDER : fromAddressFor(config.from, notification),
            Destination: { ToAddresses: [to] },
            // Replies reach the shop's front desk, not the no-reply box (ADR 20260902-sender-standards-for-ses).
            ...(receipt
              ? { ReplyToAddresses: [SUPPORT_EMAIL] }
              : notification.sender?.replyTo && {
                  ReplyToAddresses: [notification.sender.replyTo],
                }),
            EmailTags: emailTagsOf(notification),
            Content: {
              Simple: {
                Subject: { Data: message.subject, Charset: "UTF-8" },
                Body: {
                  Html: { Data: message.html, Charset: "UTF-8" },
                  Text: { Data: message.text, Charset: "UTF-8" },
                },
                Attachments: attachmentsOf(notification),
                Headers: [
                  // RFC 3834: auto-generated, so auto-responders stay quiet.
                  { Name: "Auto-Submitted", Value: "auto-generated" },
                  ...replyThreadHeaders(notification),
                  // RFC 8058 one-click unsubscribe, pointing at the POST route.
                  ...(oneClickUrl
                    ? [
                        { Name: "List-Unsubscribe", Value: `<${oneClickUrl}>` },
                        { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
                      ]
                    : []),
                ],
              },
            },
          }),
          ...(providerOptions?.signal ? [{ abortSignal: providerOptions.signal }] : []),
        );
        if (!result.MessageId) {
          return { status: "failed", retryable: true, errorCode: "invalid_response" };
        }
        return { status: "sent", providerMessageId: result.MessageId };
      } catch (error) {
        const info = sesErrorInfo(error);
        if (receipt) {
          const outcome = setupReceiptOutcome({ status: "failed", ...info });
          const errorCode = outcome.status === "accepted" ? "invalid_response" : outcome.errorCode;
          log("notification.ses_send_failed", "warn", { errorCode });
          return { status: "failed", retryable: outcome.status === "unknown", errorCode };
        }
        log("notification.ses_send_failed", "warn", info);
        return { status: "failed", ...info };
      }
    },
  };
}
