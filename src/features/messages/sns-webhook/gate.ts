import { WebhookRefusal, type WebhookRoute, webhookRoute } from "@/features/platform/webhook-route";
import { type ReadableEnvKey, readEnv } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";
import {
  confirmSnsSubscription,
  SNS_MAX_BODY_BYTES,
  type SnsMessage,
  verifySnsMessage,
} from "./rules";

const confirmationEvents = {
  ses: "ses_webhook.subscription_confirmation",
  sms: "sms_webhook.subscription_confirmation",
  email_inbound: "email_inbound.subscription_confirmation",
} as const;

export type SnsWebhookName = keyof typeof confirmationEvents;

export type SnsWebhookRouteSpec = {
  readonly webhook: SnsWebhookName;
  readonly topicArn: ReadableEnvKey;
  readonly run: (message: SnsMessage) => Promise<Response>;
};

async function answerHandshake(webhook: SnsWebhookName, message: SnsMessage): Promise<Response> {
  const confirmed = message.SubscribeURL
    ? await confirmSnsSubscription(message.SubscribeURL)
    : false;
  log(confirmationEvents[webhook], confirmed ? "info" : "warn", {
    type: message.Type,
    confirmed,
  });
  return new Response(null, { status: 200 });
}

/** Shared SNS envelope gate for routes with independently pinned topics. */
export function snsWebhookRoute({ webhook, topicArn, run }: SnsWebhookRouteSpec): WebhookRoute {
  return webhookRoute<SnsMessage>({
    webhook,
    maxBytes: SNS_MAX_BODY_BYTES,
    verify: async ({ payload }) => {
      const verification = await verifySnsMessage(payload, readEnv(topicArn));
      return verification.status === "verified"
        ? verification.message
        : new WebhookRefusal(verification.status);
    },
    run: (message) =>
      message.Type === "Notification" ? run(message) : answerHandshake(webhook, message),
  });
}
