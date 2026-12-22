import { getDb } from "@/db/client";
import { applyProviderEmailEvent } from "@/db/messages/notification-deliveries";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { markPhoneRunningLate } from "@/features/boarding/running-late";
import { shopForSmsSender } from "@/features/messages/sms-sender";
import {
  answerLateByText,
  handleSmsKeyword,
  noteCancelByText,
  parseSmsDeliveryEvent,
  parseSmsReply,
} from "@/features/messages/sms-webhook";
import { snsWebhookRoute } from "@/features/messages/sns-webhook";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * SMS delivery receipts (docs ADR 20260802-sms-delivery-receipts), and the
 * STOP and START replies to DiveDay's texting number, which AWS End User
 * Messaging forwards to the same topic (ADR 20261007-sms-stop-and-help), and
 * a `LATE` reply, which marks the diver's next departure and is answered. HELP arrives
 * too and is ignored: AWS has already answered it from the number.
 *
 * Structurally identical to `/api/webhooks/ses` — same SNS envelope, same
 * verification, same subscription handshake — because it deliberately arrives
 * the same way. SNS has no delivery webhook for a direct-to-phone `Publish`;
 * receipts go to CloudWatch Logs, and an AWS-side forwarder republishes each
 * one to this topic precisely so it lands on a transport already authenticated
 * here rather than needing a bespoke one.
 *
 * Fails closed on an unconfigured topic, an untrusted certificate host, or a
 * bad signature, before any record is read.
 */
export const POST = snsWebhookRoute({
  webhook: "sms",
  topicArn: "SMS_SNS_TOPIC_ARN",
  run: async (message) => {
    const reply = parseSmsReply(message.Message);
    if (reply.kind === "late") {
      // The signed envelope's own time, as for STOP: "said 7:42" is when the
      // diver sent it, not when a retried delivery reached us.
      const db = await getDb();
      const outcome = await markPhoneRunningLate(db, {
        phone: reply.phone,
        now: new Date(message.Timestamp),
        // The shop whose number was texted, or null on the shared sender.
        shopId: await shopForSmsSender(db, reply.destinationNumber),
      });
      const answer = await answerLateByText(db, { phone: reply.phone, outcome });
      // The number and the booking stay out of the log line.
      log("sms_webhook.reply_applied", "info", {
        kind: reply.kind,
        outcome: outcome.status,
        answer,
      });
      return new Response(null, { status: 200 });
    }
    if (reply.kind === "keyword") {
      const db = await getDb();
      const outcome = await handleSmsKeyword(db, {
        phone: reply.phone,
        body: reply.body,
        receivedAt: new Date(message.Timestamp),
        providerMessageId: message.MessageId,
        senderShopId: await shopForSmsSender(db, reply.destinationNumber),
      });
      log("sms_webhook.reply_applied", "info", { kind: reply.kind, outcome });
      return new Response(null, { status: 200 });
    }
    if (reply.kind === "cancel_asked") {
      const outcome = await noteCancelByText(await getDb(), {
        phone: reply.phone,
        word: reply.cancelWord,
        receivedAt: new Date(message.Timestamp),
        providerMessageId: message.MessageId,
      });
      log("sms_webhook.reply_applied", "info", { kind: reply.kind, seats: outcome.seats });
      return new Response(null, { status: 200 });
    }
    if (reply.kind !== "ignored") {
      // The signed envelope's own time, not ours: a retried delivery must not
      // read as newer than a reply the diver sent after it.
      await recordSmsKeyword(await getDb(), {
        phone: reply.phone,
        optedOut: reply.kind === "stop",
        keywordAt: new Date(message.Timestamp),
      });
      // CANCEL stopped texts, not the seat: the shop hears, and the diver gets
      // their booking link to cancel it themselves (notifications-09).
      if (reply.kind === "stop" && reply.cancelWord) {
        await noteCancelByText(await getDb(), {
          phone: reply.phone,
          word: reply.cancelWord,
          receivedAt: new Date(message.Timestamp),
          providerMessageId: message.MessageId,
        });
      }
      // The number is personal data and stays out of the log line.
      log("sms_webhook.reply_applied", "info", { kind: reply.kind });
      return new Response(null, { status: 200 });
    }

    const event = parseSmsDeliveryEvent(message.Message, nowDate());
    if (event.kind === "ignored") return new Response(null, { status: 200 });

    const result = await applyProviderEmailEvent(await getDb(), {
      providerMessageId: event.providerMessageId,
      status: event.status,
      detail: event.detail,
      occurredAt: event.occurredAt,
    });
    // Every courtesy text has its own delivery row, so `unknown_message` is a
    // text sent outside them (a keyword answer) or a row retention pruned.
    log("sms_webhook.delivery_applied", result === "applied" ? "info" : "warn", {
      providerMessageId: event.providerMessageId,
      status: event.status,
      result,
    });
    return new Response(null, { status: 200 });
  },
});
