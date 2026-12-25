import { and, eq, getViewSelectedFields } from "drizzle-orm";
import { mintCapability } from "@/db/accounts/capabilities";
import { withErasureCoordinatedPersonSend } from "@/db/boarding/erasure-coordinated-send";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import { recordDiverActivity } from "@/db/platform/operations";
import { capabilities, people, shops } from "@/db/schema";
import {
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
  smsRecipient,
} from "@/lib/messages/notifications";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { mustExist, orNull } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { endOfLocalDay } from "@/lib/time/zoned";
import {
  emailDelivery,
  type PersonWaiverResult,
  recordedDeliveryStatus,
  textWaiverLink,
  type WaiverDelivery,
  type WaiverDeliveryOptions,
  type WaiverSendChannel,
} from "./waiver-delivery";
import { personContactLeadTyped, seatMinorDeclared } from "./waiver-signing";
import { recordWaiverDelivery } from "./waivers";
import { openPersonRelease } from "./waivers-requests";

async function personAndShop(db: DbExecutor, shopId: string, personId: string) {
  const [found] = await db
    .select({ person: getViewSelectedFields(people), shop: shops })
    .from(people)
    .innerJoin(shops, eq(shops.id, people.shopId))
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  return found;
}

type PersonRelease = {
  shopId: string;
  personId: string;
  recordId: string;
  ctx: NonNullable<Awaited<ReturnType<typeof personAndShop>>>;
  /** The send's one instant. */
  at: Date;
  options: WaiverDeliveryOptions;
};

type LinkSend = { delivery: WaiverDelivery; providerMessageId?: string };

/** Mint the counter link, with who took it on the diver's trail in the same transaction: no trail line, no link. */
async function copyCounterLink(
  tx: DbExecutor,
  { shopId, personId, recordId, ctx, at }: PersonRelease,
  linkCopiedBy: string,
  minor: boolean,
): Promise<{ token: string; delivery: WaiverDelivery }> {
  // A counter link lasts to the end of the shop's day.
  const link = await mintCapability(tx, {
    purpose: "waiver_link",
    shopId,
    subjectId: recordId,
    now: at,
    expiresAt: endOfLocalDay(at, ctx.shop.timezone),
  });
  const recorded = await recordDiverActivity(tx, {
    shopId,
    personId,
    actorPersonId: linkCopiedBy,
    code: "waiver_link_copied",
    waiverRecordId: recordId,
  });
  if (!recorded) throw new CopyLinkNotRecorded();
  if (minor) {
    // The desk's word, naming this very link: signing asks for it.
    const confirmed = await recordDiverActivity(tx, {
      shopId,
      personId,
      actorPersonId: linkCopiedBy,
      code: "waiver_counter_guardian_confirmed",
      waiverRecordId: recordId,
      linkId: link.id,
    });
    if (!confirmed) throw new CopyLinkNotRecorded();
  }
  return { token: link.token, delivery: publicAppUrl() ? "link_only" : "no_app_origin" };
}

/** Text or email the week-long link; one that reached nobody is withdrawn, or it would block the diver's own rescue. */
async function sendReleaseLink(
  tx: DbExecutor,
  release: PersonRelease,
  channel: Exclude<WaiverSendChannel, "link">,
): Promise<LinkSend> {
  const { shopId, recordId, ctx, at, options } = release;
  const origin = publicAppUrl();
  if (!origin) return { delivery: "no_app_origin" };
  const { phone, email } = ctx.person;
  const to = channel === "sms" ? smsRecipient(phone) : email;
  if (!to) return { delivery: channel === "sms" ? "no_phone" : "no_email" };
  const link = await mintCapability(tx, {
    purpose: "release_link",
    shopId,
    subjectId: recordId,
    now: at,
  });
  const completionUrl = new URL(`/waivers/${link.token}`, `${origin}/`).toString();
  const sent =
    channel === "sms"
      ? await textWaiverLink(tx, {
          shopId,
          phone,
          shopName: ctx.shop.name,
          locale: recipientLocale(ctx.person.locale, ctx.shop.defaultLocale),
          completionUrl,
          providers: options.textProviders,
          signal: notificationProviderSignal(),
        })
      : await emailReleaseLink(tx, release, { to, completionUrl, expiresAt: link.expiresAt });
  if (sent.delivery !== "sent") {
    await tx.update(capabilities).set({ revokedAt: at }).where(eq(capabilities.id, link.id));
  }
  return sent;
}

async function emailReleaseLink(
  tx: DbExecutor,
  { shopId, recordId, ctx, options }: PersonRelease,
  link: { to: string; completionUrl: string; expiresAt: Date | null },
): Promise<LinkSend> {
  const result = await sendAndRecordNotification(
    tx,
    {
      kind: "waiver_request",
      waiverRecordId: recordId,
      shopId,
      to: link.to,
      locale: recipientLocale(ctx.person.locale, ctx.shop.defaultLocale),
      diverName: ctx.person.fullName,
      shopName: ctx.shop.name,
      completionUrl: link.completionUrl,
      expiresAt: mustExist(link.expiresAt, "a release link's last day"),
      timezone: ctx.shop.timezone,
    },
    { provider: options.provider, signal: notificationProviderSignal() },
  );
  if (result.status !== "sent") return { delivery: emailDelivery(result) };
  return { delivery: "sent", providerMessageId: result.providerMessageId };
}

async function deliverPersonRelease(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  options: WaiverDeliveryOptions,
): Promise<PersonWaiverResult | null> {
  const ctx = await personAndShop(tx, shopId, personId);
  if (!ctx) return null;
  const { actorPersonId = null, now, channel = "email" } = options;
  const outcome = await openPersonRelease(tx, { shopId, personId, actorPersonId, now });
  const about = { bookingId: null, diverName: ctx.person.fullName };
  if (!outcome.ok) {
    const reason = outcome.reason === "already_completed" ? "already_completed" : "error";
    return { ok: false, ...about, reason };
  }
  const linkCopiedBy = channel === "link" ? actorPersonId : null;
  if (channel === "link" && !linkCopiedBy) return { ok: false, ...about, reason: "error" };
  // Read once the diver is locked: waiting for the lock can cross midnight.
  const { now: at = nowDate() } = options;
  // A minor's release, by the date of birth on file or "Under 18" on any
  // live seat: signed, it covers every seat they hold.
  const minor = guardianSignatureRequired(
    ctx.person.dateOfBirth,
    signingDate(at, ctx.shop.timezone),
    await seatMinorDeclared(tx, { shopId, personId, bookingId: null }, at),
  );
  // Copy link asks the desk about a guardian before anything is minted.
  if (channel === "link" && minor && options.guardianPresent !== true) {
    return { ok: true, ...about, token: null, delivery: "guardian_check" };
  }
  // A minor whose contact the party's lead may have typed gets no mailed
  // link: that address cannot prove a guardian.
  if (channel !== "link" && minor && (await personContactLeadTyped(tx, shopId, personId))) {
    return { ok: true, ...about, token: null, delivery: "guardian_needed" };
  }
  const release: PersonRelease = { shopId, personId, recordId: outcome.recordId, ctx, at, options };
  const copied = linkCopiedBy ? await copyCounterLink(tx, release, linkCopiedBy, minor) : null;
  const sent: LinkSend =
    copied === null
      ? await sendReleaseLink(tx, release, channel === "sms" ? "sms" : "email")
      : copied;
  await recordWaiverDelivery(tx, {
    shopId,
    waiverRecordId: outcome.recordId,
    channel,
    delivery: {
      status: recordedDeliveryStatus(sent.delivery),
      providerMessageId: sent.providerMessageId,
    },
    now: at,
  });
  return { ok: true, ...about, token: orNull(copied?.token), delivery: sent.delivery };
}

/**
 * The same for a diver with no booking: one release kept open across sends. Copy link mints a counter link
 * (`waiver_link`, to the end of the shop's day); email and text mint a week-long `release_link` that never comes
 * back. A send never closes a link already out (ux-over-hardening); one reaching nobody withdraws only itself.
 */
export async function issueAndDeliverPersonWaiver(
  db: AppDb,
  shopId: string,
  personId: string,
  options: WaiverDeliveryOptions = {},
): Promise<PersonWaiverResult> {
  const observed = await personAndShop(db, shopId, personId);
  if (!observed) return { ok: false, bookingId: null, diverName: null, reason: "error" };
  const fenced = await withErasureCoordinatedPersonSend(
    db,
    {
      shopId,
      personId,
      expectedEmail: observed.person.email,
      expectedPhone: observed.person.phone,
    },
    (tx) => deliverPersonRelease(tx, shopId, personId, options),
  );
  return (
    fenced ?? { ok: false, bookingId: null, diverName: observed.person.fullName, reason: "error" }
  );
}

class CopyLinkNotRecorded extends Error {}
