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
export const WHATSAPP_MESSAGE_ID = "wamid.%";

/** A `wamid.` this erasure already rewrote: the prefix and a SHA-256, nothing else. */
export const FORGOTTEN_WHATSAPP_MESSAGE_ID = "^wamid\\.[0-9a-f]{64}$";

/**
 * Rewrite every WhatsApp message id kept for this diver to `wamid.` plus a
 * SHA-256 of itself. Meta's id embeds the
 * recipient's number in base64, so a kept id is the erased number in another
 * spelling. The rewrite keeps what the row is for — evidence that a WhatsApp
 * message went, still found by its `wamid.` prefix — and drops the number.
 * A delivery status Meta sends later for one of these no longer matches, which
 * is the price: the diver is erased.
 *
 * Runs before every sweep, so the inbox redaction has not yet overwritten the
 * number a message came from. The same rows the redaction reaches: by the
 * diver's bookings, their waiver records, their person link, and the number
 * on their record.
 *
 * Nothing is owed at Meta for these (ADR 20260803-processor-erasure-obligations,
 * "Widened"): the Cloud API keeps a message at most 30 days and
 * offers a business no view or delete, so this rewrite, the inbox redaction
 * and DiveDay's own retention are the whole of WhatsApp's share.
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
  await tx
    .update(waiverRecords)
    .set({ deliveryProviderMessageId: forgotten(waiverRecords.deliveryProviderMessageId) })
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        unforgotten(waiverRecords.deliveryProviderMessageId),
      ),
    );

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

/** The erasure's "the inbox (ADR 20260907-two-way-inbox)" sweep. */
export async function scrubInbox(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // What the diver wrote is theirs end to end — the words, the subject, and the
  // address they wrote from — and what the shop wrote back names them in the
  // `To:` and usually in the body. Redacted rather than deleted, like the pulse
  // above: the row stays as the shop's record that a conversation happened, on
  // the day it happened, and nothing else. Keyed on the link first, then on the
  // address the diver held, for the same reason as the course-inquiry sweep:
  // a stranger's message that matched nobody at the time can still be theirs.
  // `emailMessageId` goes with them: it is a string the diver's own mail client
  // wrote, and many clients build it from the local part of the sender's
  // address, so leaving it behind hands back the address the line above just
  // redacted.
  // A Claude translation of the message is the diver's words in another
  // language (ADR 20261018-claude-assists), so it goes with the body; the tag
  // beside it says what kind of message it was and names nobody.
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
    // `sendError` too, and not as tidiness: SES, SNS and Meta all quote the
    // recipient back in their failure strings ("Email address is not
    // verified: ..."), so a reply that failed to a diver who is later erased
    // would leave their address in the one row this sweep had just cleaned.
    .set({ body: REDACTED_TEXT, toAddress: REDACTED_TEXT, sendError: null })
    .where(and(eq(staffReplies.shopId, shopId), eq(staffReplies.personId, personId)));
  return [];
}

/**
 * **Incident reports keep the report and unlink the diver** (ADR
 * 20261012-incident-reports, H-20261013-incident-report-erasure).
 *
 * A report is the shop's liability record for everybody in it, so erasing one
 * diver never deletes it. What goes is their record, not the words staff wrote:
 *
 * - the rows naming them by **booking** stay, and read the erased name through
 *   the live join, which the people sweep above already rewrote;
 * - an **outsider** row that carries their name is redacted, because a staffer
 *   typed the diver in by hand as the only handle on that row;
 * - the narrative and the addenda are staff prose and are **not** swept:
 * erasure removes a person's own data, not every
 *   sentence somebody else wrote that mentions them.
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
        // A held report is never rewritten. `linkedToHeldIncident`
        // already refuses an erasure this would reach; this keeps the sweep
        // safe on its own.
        sql`not exists (select 1 from ${incidentReports}
          where ${incidentReports.id} = ${incidentReportPeople.reportId}
          and ${incidentReports.legalHoldAt} is not null)`,
      ),
    )
    .returning({ id: incidentReportPeople.id });
  logFuzzyMatch(ctx, "incident_outsider_name", outsiders.length);
  return [];
}

/** The erasure's "the un-normalized PII blob" sweep. */
export async function scrubPiiBlob(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, bookingIds, owned } = ctx;
  // `notification_send_queue.payload_sealed` is a rendered outbound message
  // carrying the recipient's name and address, with no person_id to sweep on.
  // It is a work queue, not evidence (that lives in notification_deliveries),
  // so the rows go. Only *live* ones are reachable, and only live ones hold
  // anything: a row past its terminal write has had its payload, recipient and
  // booking cleared by the drain, so there is nothing left in it to erase.
  //
  // The two matches read `recipient_email` and `booking_id`, which are columns
  // rather than `payload ->> …` probes because the payload is sealed and
  // nothing can read through it. That made the sweep stronger,
  // not weaker: the same two handles, now typed and indexable, and no longer
  // silently missing a row whose blob spelled a field differently.
  //
  // The address match is fuzzy in one direction that is worth seeing:
  // `people_shop_email_unique` is partial on *live* rows, so a soft-deleted
  // duplicate person can legitimately hold the same address as a live one, and
  // erasing the deleted record drops the live person's queued mail. There is
  // still no tighter predicate — this queue carries no `person_id` — so the
  // match stays and the count is logged.
  //
  // **Both address handles, not just the recipient's.** A kind whose *subject*
  // is not the person it is addressed to used to be out of reach entirely:
  // `interest_received` mails the shop's own front desk about a diver who used
  // the public composer and carries their name, address, phone and free-text
  // message, and the `new_account` operator alert is the same shape about an owner. A
  // retryable failure plus an erasure before the retry drained left all of
  // that in a live row nothing here matched. `subject_email` is what
  // `queueRetry` now lifts out for them; one statement rather
  // than two because the delete is the same delete and the count is the same
  // count.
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
  // **A minor's guardians** are not swept from this queue by
  // address: a queued row the diver's bookings carry went with the booking
  // sweep below, and a row to the same parent that is not tied to this diver
  // (a sibling's booking mail) is not this erasure's to drop.
  // **Bounce records** (`email_bounces`): an address in clear with the reason
  // its mail bounced. By address on this shop's rows, case-insensitively like
  // every address sweep here. DiveDay's own mail that named no shop is not
  // this shop's to delete; retention takes it within 90 days. A record of
  // mail this person *sent* as staff keeps the bounce and loses their name.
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
  // A guardian address only this diver's releases held (see `guardianEmails`):
  // its bounce records go, and the provider's words that quote it on this
  // shop's delivery log are cleared, as the diver's own are by booking above.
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
  // **The shop's shore contact** (H-20261014-stale-roll-call-recipients security review). A shop can name
  // somebody it also has as a diver as the address its stale roll-call alerts
  // go to. That address is the diver's, held in the shop's settings with the
  // consent and confirmation that vouch for it, and in the links minted for
  // it; erasing the diver takes all of it, and the shop has no shore contact
  // until it saves one again. By address only, case-insensitively, the same
  // handle every other address sweep here uses.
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
    // The bookkeeper's month-end address, on the same footing: a
    // diver's address there goes with the diver, with its confirmation, the
    // hash of its confirm link and its claim, and the month stops leaving the
    // shop until an owner sets an address again.
    const unsent = await tx
      .update(shops)
      .set(BOOKKEEPER_CLEARED)
      .where(and(eq(shops.id, shopId), sql`lower(${shops.bookkeeperEmail}) = ${address}`))
      .returning({ id: shops.id });
    logFuzzyMatch(ctx, "bookkeeper_email", unsent.length);
    if (unsent.length > 0) ctx.found.bookkeeperCleared = true;
    // The links mailed to that address: each names it.
    await tx
      .delete(capabilities)
      .where(and(eq(capabilities.shopId, shopId), eq(capabilities.sentTo, address)));
  }
  // The number, for the interest that gave one and no address. Runs after the
  // address sweep so the count is the rows the number reached that the address
  // did not — the over-reach, isolated, exactly as the date-interest
  // statements split theirs. It exists because the public composer takes
  // an address *or* a number (`hasReplyPath`, src/app/actions/inquiry.ts): a
  // diver who leaves only a number produces a `interest_received` carrying their
  // name, that number and up to 1,500 characters of free text, and no address
  // handle can see it. The first version of this fix shipped exactly that hole.
  //
  // Fuzzier than the address by the same distance, and accepted for the same
  // written reason: a household number is shared, so this can drop a partner's
  // queued interest notice. That costs a retry of a notification whose own
  // date interest this transaction blanks anyway.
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
          // A finished conditions-hold row has dropped its booking handle and
          // keeps only its key, `trip-conditions-hold/<seat>/<published>`
          //: matched by the seat in it.
          and(
            like(notificationSendQueue.idempotencyKey, "trip-conditions-hold/%"),
            inArray(sql`split_part(${notificationSendQueue.idempotencyKey}, '/', 2)`, bookingIds),
          ),
        ),
      ),
    );
  }
  // A held send names its people only inside `intent`: a waiver
  // send by `personId` or `bookingIds`. One still inside its hold is taken
  // back, so nothing leaves for the erased diver.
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
