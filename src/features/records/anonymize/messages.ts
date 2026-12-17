import { and, eq, inArray, isNotNull, like, ne, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { AppTransaction } from "@/db/client";
import {
  capabilities,
  emailBounces,
  inboundMessages,
  incidentReportPeople,
  incidentReports,
  notificationDeliveries,
  notificationSendQueue,
  shops,
  staffReplies,
  waiverDeliveries,
  waiverRecords,
} from "@/db/schema/index";
import { forgetWaiverMessageIds } from "@/db/waivers/waiver-records";
import { BOOKKEEPER_CLEARED } from "@/features/money/bookkeeper";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import {
  buddyMemberNameMatch,
  erasablePhoneDigits,
  logFuzzyMatch,
} from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";

/** Meta's message ids start `wamid.`; SES's and SNS's never do. */
const WHATSAPP_MESSAGE_ID = "wamid.%";

/** A `wamid.` this erasure already rewrote: the prefix and a SHA-256, nothing else. */
const FORGOTTEN_WHATSAPP_MESSAGE_ID = "^wamid\\.[0-9a-f]{64}$";

/**
 * Rewrite every kept WhatsApp id to `wamid.` plus its SHA-256: Meta's id embeds the number in base64. A
 * later status for one no longer matches; that is the price. Runs before every sweep, while the inbox still
 * holds the number. Nothing is owed at Meta (ADR 20260803-processor-erasure-obligations).
 */
export async function forgetWhatsAppMessageIds(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<void> {
  const { shopId, personId, bookingIds } = ctx;
  const forgotten = (column: AnyPgColumn) =>
    sql`'wamid.' || encode(sha256(convert_to(${column}, 'UTF8')), 'hex')`;
  const unforgotten = (column: AnyPgColumn) =>
    and(like(column, WHATSAPP_MESSAGE_ID), sql`${column} !~ ${FORGOTTEN_WHATSAPP_MESSAGE_ID}`);

  if (bookingIds.length > 0) {
    await tx
      .update(notificationDeliveries)
      .set({ providerMessageId: forgotten(notificationDeliveries.providerMessageId) })
      .where(
        and(
          eq(notificationDeliveries.shopId, shopId),
          inArray(notificationDeliveries.bookingId, bookingIds),
          unforgotten(notificationDeliveries.providerMessageId),
        ),
      );
  }

  const records = tx
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, shopId), eq(waiverRecords.personId, personId)));
  await tx
    .update(waiverDeliveries)
    .set({ providerMessageId: forgotten(waiverDeliveries.providerMessageId) })
    .where(
      and(
        eq(waiverDeliveries.shopId, shopId),
        inArray(waiverDeliveries.waiverRecordId, records),
        unforgotten(waiverDeliveries.providerMessageId),
      ),
    );
  await forgetWaiverMessageIds(tx, { shopId, personId, forgotten, unforgotten });

  const recordDigits = erasablePhoneDigits(ctx.phone);
  await tx
    .update(inboundMessages)
    .set({ providerMessageId: forgotten(inboundMessages.providerMessageId) })
    .where(
      and(
        eq(inboundMessages.shopId, shopId),
        eq(inboundMessages.channel, "whatsapp"),
        recordDigits
          ? or(
              eq(inboundMessages.personId, personId),
              eq(inboundMessages.fromAddress, recordDigits),
            )
          : eq(inboundMessages.personId, personId),
        unforgotten(inboundMessages.providerMessageId),
      ),
    );
  await tx
    .update(staffReplies)
    .set({ providerMessageId: forgotten(staffReplies.providerMessageId) })
    .where(
      and(
        eq(staffReplies.shopId, shopId),
        eq(staffReplies.personId, personId),
        unforgotten(staffReplies.providerMessageId),
      ),
    );
}

export async function scrubInbox(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // The diver's words, subject and address, and the shop's reply naming them, are redacted; the row stays.
  // Keyed on the link, then the address. `emailMessageId` goes too: clients build it from the sender's local
  // part. A translation is the diver's words (ADR 20261018-claude-assists).
  const blankMessage = {
    body: REDACTED_TEXT,
    subject: null,
    fromAddress: REDACTED_TEXT,
    emailMessageId: null,
    assistTranslation: null,
  };
  await tx
    .update(inboundMessages)
    .set(blankMessage)
    .where(and(eq(inboundMessages.shopId, shopId), eq(inboundMessages.personId, personId)));
  if (ctx.email) {
    await tx
      .update(inboundMessages)
      .set(blankMessage)
      .where(
        and(
          eq(inboundMessages.shopId, shopId),
          eq(inboundMessages.channel, "email"),
          eq(inboundMessages.fromAddress, ctx.email.toLowerCase()),
        ),
      );
  }
  const inboundPhoneDigits = erasablePhoneDigits(ctx.phone);
  if (inboundPhoneDigits) {
    const byPhone = await tx
      .update(inboundMessages)
      .set(blankMessage)
      .where(
        and(
          eq(inboundMessages.shopId, shopId),
          ne(inboundMessages.channel, "email"),
          eq(inboundMessages.fromAddress, inboundPhoneDigits),
        ),
      )
      .returning({ id: inboundMessages.id });
    logFuzzyMatch(ctx, "inbound_message_phone", byPhone.length);
  }
  await tx
    .update(staffReplies)
    // Providers quote the recipient in their failure strings.
    .set({ body: REDACTED_TEXT, toAddress: REDACTED_TEXT, sendError: null })
    .where(and(eq(staffReplies.shopId, shopId), eq(staffReplies.personId, personId)));
  return [];
}

/**
 * Incident reports keep the report and unlink the diver (ADR 20261012-incident-reports,
 * H-20261013-incident-report-erasure): booking rows read the erased name live, an outsider row with
 * their name is redacted, and staff narrative and addenda are not swept.
 */
export async function scrubIncidentReports(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId } = ctx;
  const pattern = buddyMemberNameMatch(ctx.fullName);
  if (!pattern) return [];
  const outsiders = await tx
    .update(incidentReportPeople)
    .set({ outsiderName: REDACTED_TEXT })
    .where(
      and(
        eq(incidentReportPeople.shopId, shopId),
        sql`${incidentReportPeople.outsiderName} ~* ${pattern}`,
        // A held report is never rewritten; this keeps the sweep safe on its own.
        sql`not exists (select 1 from ${incidentReports}
          where ${incidentReports.id} = ${incidentReportPeople.reportId}
          and ${incidentReports.legalHoldAt} is not null)`,
      ),
    )
    .returning({ id: incidentReportPeople.id });
  logFuzzyMatch(ctx, "incident_outsider_name", outsiders.length);
  return [];
}

export async function scrubPiiBlob(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, bookingIds, owned } = ctx;
  // The send queue's sealed payload carries name and address with no person_id; it is a work queue, so live
  // rows go, matched on `recipient_email`, `subject_email` (a kind about someone it is not addressed to) and
  // `booking_id`. A soft-deleted duplicate may share a live person's address; accepted and logged.
  if (ctx.email) {
    const address = ctx.email.toLowerCase();
    const dropped = await tx
      .delete(notificationSendQueue)
      .where(
        and(
          eq(notificationSendQueue.shopId, shopId),
          or(
            sql`lower(${notificationSendQueue.recipientEmail}) = ${address}`,
            sql`lower(${notificationSendQueue.subjectEmail}) = ${address}`,
          ),
        ),
      )
      .returning({ id: notificationSendQueue.id });
    logFuzzyMatch(ctx, "send_queue_address", dropped.length);
  }
  // A guardian's queued mail not tied to this diver is not this erasure's. Bounce records go by address on
  // this shop's rows; DiveDay's own retention takes the rest.
  if (ctx.email) {
    const address = ctx.email.toLowerCase();
    const bounces = await tx
      .delete(emailBounces)
      .where(
        and(eq(emailBounces.shopId, shopId), sql`lower(${emailBounces.recipient}) = ${address}`),
      )
      .returning({ id: emailBounces.id });
    logFuzzyMatch(ctx, "email_bounce_address", bounces.length);
  }
  // An address only this diver's releases held.
  if (ctx.guardianEmails.length > 0) {
    const bounces = await tx
      .delete(emailBounces)
      .where(
        and(
          eq(emailBounces.shopId, shopId),
          inArray(sql`lower(${emailBounces.recipient})`, ctx.guardianEmails),
        ),
      )
      .returning({ id: emailBounces.id });
    logFuzzyMatch(ctx, "email_bounce_guardian_address", bounces.length);
    const quotes = (column: AnyPgColumn) =>
      or(
        ...ctx.guardianEmails.map(
          (address) => sql`position(${address} in lower(coalesce(${column}, ''))) > 0`,
        ),
      );
    const deliveries = await tx
      .update(notificationDeliveries)
      .set({ providerDetail: null, sendError: null })
      .where(
        and(
          eq(notificationDeliveries.shopId, shopId),
          or(
            quotes(notificationDeliveries.providerDetail),
            quotes(notificationDeliveries.sendError),
          ),
        ),
      )
      .returning({ id: notificationDeliveries.id });
    logFuzzyMatch(ctx, "delivery_guardian_address", deliveries.length);
  }
  await tx
    .update(emailBounces)
    .set({ sentByPersonId: null })
    .where(eq(emailBounces.sentByPersonId, ctx.personId));
  // A shore contact who is also this diver loses the address, consent and links; the shop has none until it
  // saves one (H-20261014-stale-roll-call-recipients).
  if (ctx.email) {
    const address = ctx.email.toLowerCase();
    const cleared = await tx
      .update(shops)
      .set({
        shoreAlertEmail: null,
        shoreAlertConsentAt: null,
        shoreAlertConsentByPersonId: null,
        shoreAlertConfirmedAt: null,
      })
      .where(and(eq(shops.id, shopId), sql`lower(${shops.shoreAlertEmail}) = ${address}`))
      .returning({ id: shops.id });
    logFuzzyMatch(ctx, "shore_alert_email", cleared.length);
    // The bookkeeper's address on the same footing.
    const unsent = await tx
      .update(shops)
      .set(BOOKKEEPER_CLEARED)
      .where(and(eq(shops.id, shopId), sql`lower(${shops.bookkeeperEmail}) = ${address}`))
      .returning({ id: shops.id });
    logFuzzyMatch(ctx, "bookkeeper_email", unsent.length);
    if (unsent.length > 0) ctx.found.bookkeeperCleared = true;
    await tx
      .delete(capabilities)
      .where(and(eq(capabilities.shopId, shopId), eq(capabilities.sentTo, address)));
  }
  // The number, for an interest that gave no address (the composer takes either). After the address sweep,
  // so the count is the over-reach alone; a household number is shared, accepted as elsewhere.
  const queuePhoneDigits = erasablePhoneDigits(ctx.phone);
  if (queuePhoneDigits) {
    const droppedByPhone = await tx
      .delete(notificationSendQueue)
      .where(
        and(
          eq(notificationSendQueue.shopId, shopId),
          sql`regexp_replace(coalesce(${notificationSendQueue.subjectPhone}, ''), '\\D', '', 'g') = ${queuePhoneDigits}`,
        ),
      )
      .returning({ id: notificationSendQueue.id });
    logFuzzyMatch(ctx, "send_queue_subject_phone", droppedByPhone.length);
  }
  if (owned) {
    await tx.delete(notificationSendQueue).where(
      and(
        eq(notificationSendQueue.shopId, shopId),
        or(
          inArray(notificationSendQueue.bookingId, bookingIds),
          inArray(
            notificationSendQueue.idempotencyKey,
            bookingIds.map((id) => `fly-safe-correction/${id}`),
          ),
          // A finished conditions-hold row keeps only its key, matched by the seat in it.
          and(
            like(notificationSendQueue.idempotencyKey, "trip-conditions-hold/%"),
            inArray(sql`split_part(${notificationSendQueue.idempotencyKey}, '/', 2)`, bookingIds),
          ),
        ),
      ),
    );
  }
  // A held send names its people only inside `intent`; one still held is taken back.
  await tx
    .delete(notificationSendQueue)
    .where(
      and(
        eq(notificationSendQueue.shopId, shopId),
        isNotNull(notificationSendQueue.intent),
        eq(notificationSendQueue.status, "queued"),
        or(
          sql`${notificationSendQueue.intent}->>'personId' = ${ctx.personId}`,
          ...(owned
            ? bookingIds.map(
                (id) =>
                  sql`${notificationSendQueue.intent} @> ${JSON.stringify({ bookingIds: [id] })}::jsonb`,
              )
            : []),
        ),
      ),
    );
  return [];
}
