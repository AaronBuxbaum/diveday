import { and, count, eq, gt, isNull, type SQL, sql } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { notificationProviderForDb, sendNotification } from "@/db/messages/notifications";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { interestReplies, interests, people, shops } from "@/db/schema/index";
import { parseCharterQuote } from "@/features/bookings/charter-quote";
import {
  foldInterestReplyForText,
  INTEREST_REPLY_DAILY_CAP,
  interestReplyProblem,
  interestReplyRoute,
  normalizeInterestReply,
} from "@/features/bookings/interest-reply";
import { INTEREST_REPLY_MAX } from "@/lib/bookings/interest-reply-limit";
import {
  type CourtesyProvider,
  charterQuoteLine,
  interestReplySubject,
  interestReplyText,
  type NotificationProvider,
  recipientLocale,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

export type InterestReplyProviders = {
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  whatsAppProviders?: Map<string, CourtesyProvider>;
};

type InterestReplyRefusal =
  | "empty"
  | "too_long"
  /** Another shop's id reads the same. */
  | "not_found"
  | "not_open"
  /** The row keeps its `tel:` link. */
  | "no_route"
  | "capped"
  | "cannot_be_sent"
  | "quote_not_a_charter"
  | "bad_quote"
  | "quote_not_allowed";

export type InterestReplyResult =
  | { status: "sent"; channel: "email" | "sms" | "whatsapp"; replyId: string }
  | { status: "refused"; reason: InterestReplyRefusal }
  | {
      status: "failed";
      channel: "email" | "sms" | "whatsapp";
      replyId: string;
      reason: "not_configured" | "send_failed";
    };

const DAY_MS = 24 * 60 * 60 * 1000;

type Delivery =
  | { status: "sent"; providerMessageId: string }
  | { status: "not_configured" }
  | { status: "failed"; errorCode?: string };

function readReplyRequest(db: AppDb, shopId: string, interestId: string) {
  return db
    .select({
      email: interests.email,
      phone: interests.phone,
      closedAt: interests.closedAt,
      charter: interests.charter,
      personLocale: people.locale,
      shopName: shops.name,
      shopLocale: shops.defaultLocale,
      shopCountry: shops.addressCountry,
      shopCurrency: shops.currency,
    })
    .from(interests)
    .innerJoin(shops, eq(shops.id, interests.shopId))
    .leftJoin(people, and(eq(people.id, interests.personId), eq(people.shopId, interests.shopId)))
    .where(
      and(eq(interests.id, interestId), eq(interests.shopId, shopId), eq(interests.scope, "date")),
    )
    .limit(1);
}

type ReplyClaim = {
  shopId: string;
  interestId: string;
  sentByPersonId: string;
  scope: SQL | undefined;
  shopCountry: string | null;
  replyId: string;
  body: string;
  locale: ReturnType<typeof recipientLocale>;
  now: Date;
};

/** Closes the request and writes the pending reply in one transaction; null when somebody else claimed it. */
async function claimReply(db: AppDb, input: ReplyClaim) {
  const { scope, replyId, body, locale, now } = input;
  // The claim and the reply row are one write; nothing is sent inside it.
  // The address is read from the claim: an erasure in between must not put the erased contact back and send to it.
  const noRoute = Symbol("no_route");
  try {
    return await db.transaction(async (tx) => {
      const [claim] = await tx
        .update(interests)
        .set({ closedAt: now, closedAs: "replied" })
        .where(and(scope, isNull(interests.closedAt)))
        .returning({ email: interests.email, phone: interests.phone });
      if (!claim) return null;
      const current = interestReplyRoute(claim, input.shopCountry);
      if (!current) throw noRoute;
      await tx.insert(interestReplies).values({
        id: replyId,
        shopId: input.shopId,
        interestId: input.interestId,
        // A text may still go on either channel; the settle below says which.
        channel: current.channel === "email" ? "email" : "sms",
        toAddress: current.to,
        body: current.channel === "email" ? body : foldInterestReplyForText(body),
        locale,
        sentByPersonId: input.sentByPersonId,
        status: "pending",
        sentAt: now,
      });
      return current;
    });
  } catch (error) {
    if (error === noRoute) return "no_route";
    throw error;
  }
}

type ReplySend = {
  shopId: string;
  replyId: string;
  route: NonNullable<ReturnType<typeof interestReplyRoute>>;
  locale: ReturnType<typeof recipientLocale>;
  shopName: string;
  body: string;
  sentBody: string;
};

async function transportReply(
  db: AppDb,
  input: ReplySend,
  providers: InterestReplyProviders,
): Promise<{
  channel: "email" | "sms" | "whatsapp";
  delivery: Delivery | "cannot_be_sent";
}> {
  const { replyId, route, locale, body, sentBody } = input;
  if (route.channel === "email") {
    const sent = await sendNotification(
      db,
      {
        kind: "staff_reply",
        replyId,
        shopId: input.shopId,
        to: route.to,
        locale,
        shopName: input.shopName,
        subject: interestReplySubject(locale, input.shopName),
        body,
      },
      notificationProviderForDb(providers.emailProvider),
      { retryPolicy: "disabled" },
    );
    if (sent.status === "failed" && sent.errorCode === "invalid_notification") {
      return { channel: "email", delivery: "cannot_be_sent" };
    }
    return {
      channel: "email",
      delivery:
        sent.status === "sent"
          ? { status: "sent", providerMessageId: sent.providerMessageId }
          : sent.status === "not_configured"
            ? { status: "not_configured" }
            : { status: "failed", errorCode: sent.errorCode },
    };
  }
  const senders =
    providers.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [input.shopId]));
  const sms = stopListedSmsProvider(db, providers.smsProvider ?? smsProviderFromEnvironment());
  const sent = await sendCourtesyMessage(
    {
      to: route.to,
      body: interestReplyText(locale, input.shopName, sentBody),
      locale,
      shopName: input.shopName,
    },
    { sms, whatsapp: senders.get(input.shopId) ?? null },
  );
  return {
    channel: sent.channel,
    delivery:
      sent.delivery.status === "sent"
        ? { status: "sent", providerMessageId: sent.delivery.providerMessageId }
        : sent.delivery.status === "not_configured"
          ? { status: "not_configured" }
          : { status: "failed", errorCode: sent.delivery.errorCode },
  };
}

async function settleReply(
  db: AppDb,
  thisReply: SQL | undefined,
  channel: "email" | "sms" | "whatsapp",
  delivery: Delivery,
) {
  await db
    .update(interestReplies)
    .set({
      channel,
      status: delivery.status,
      // Not after an erasure: a WhatsApp message id spells the number (`scrubInterests`).
      providerMessageId:
        delivery.status === "sent"
          ? sql`case when ${interestReplies.toAddress} is null then null else ${delivery.providerMessageId} end`
          : null,
      sendErrorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
    })
    .where(thisReply);
}

/** The quote in cents this staffer may attach to this request, or why not. */
async function allowedQuote(
  db: AppDb,
  input: { shopId: string; sentByPersonId: string; quote?: string | null },
  row: { shopCurrency: string; charter: unknown },
): Promise<
  { cents: number | null } | { refused: "bad_quote" | "quote_not_a_charter" | "quote_not_allowed" }
> {
  const quote = parseCharterQuote(input.quote ?? "", row.shopCurrency);
  if (!quote.ok) return { refused: "bad_quote" };
  const quoteCents = quote.cents;
  if (quoteCents !== null && !row.charter) return { refused: "quote_not_a_charter" };
  if (
    quoteCents !== null &&
    !(await canPerson(db, input.shopId, input.sentByPersonId, "quoteCharter"))
  )
    return { refused: "quote_not_allowed" };
  return { cents: quoteCents };
}

/**
 * Reply to a date request and close it as `replied`. The address is the request's, never the form's. Email via `staff_reply`, else a text via `sendCourtesyMessage`.
 * Claimed before sending (a conditional update on an open row), so two staffers send one reply; a failed send gives the claim back. Every attempt is recorded; nothing retries later.
 */
export async function sendInterestReply(
  db: AppDb,
  input: {
    shopId: string;
    interestId: string;
    body: string;
    sentByPersonId: string;
    /** Parsed here in the currency this writer stores and sends, never one the caller names. */
    quote?: string | null;
    now?: Date;
  },
  providers: InterestReplyProviders = {},
): Promise<InterestReplyResult> {
  const problem = interestReplyProblem(input.body);
  if (problem) return { status: "refused", reason: problem };
  const typed = normalizeInterestReply(input.body);

  const [row] = await readReplyRequest(db, input.shopId, input.interestId);
  if (!row) return { status: "refused", reason: "not_found" };
  if (row.closedAt) return { status: "refused", reason: "not_open" };
  const quoted = await allowedQuote(db, input, row);
  if ("refused" in quoted) return { status: "refused", reason: quoted.refused };
  const quoteCents = quoted.cents;
  const firstRoute = interestReplyRoute({ email: row.email, phone: row.phone }, row.shopCountry);
  if (!firstRoute) return { status: "refused", reason: "no_route" };
  // The bound is on the message as sent, quote included, checked before anything is claimed.
  const locale = recipientLocale(row.personLocale, row.shopLocale);
  const body =
    quoteCents === null
      ? typed
      : `${charterQuoteLine(locale, quoteCents, row.shopCurrency)}\n\n${typed}`;
  if (body.length > INTEREST_REPLY_MAX) return { status: "refused", reason: "too_long" };

  const now = input.now ?? nowDate();
  // A provider that timed out may still have delivered.
  const [attempts] = await db
    .select({ n: count() })
    .from(interestReplies)
    .where(
      and(
        eq(interestReplies.shopId, input.shopId),
        eq(interestReplies.interestId, input.interestId),
        gt(interestReplies.sentAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  if ((attempts?.n ?? 0) >= INTEREST_REPLY_DAILY_CAP)
    return { status: "refused", reason: "capped" };

  const scope = and(
    eq(interests.id, input.interestId),
    eq(interests.shopId, input.shopId),
    eq(interests.scope, "date"),
  );
  const replyId = crypto.randomUUID();
  const claimedRoute = await claimReply(db, {
    shopId: input.shopId,
    interestId: input.interestId,
    sentByPersonId: input.sentByPersonId,
    scope,
    shopCountry: row.shopCountry,
    replyId,
    body,
    locale,
    now,
  });
  if (claimedRoute === "no_route") return { status: "refused", reason: "no_route" };
  if (!claimedRoute) return { status: "refused", reason: "not_open" };
  const route = claimedRoute;
  const sentBody = route.channel === "email" ? body : foldInterestReplyForText(body);
  const release = () =>
    db
      .update(interests)
      .set({ closedAt: null, closedAs: null })
      .where(and(scope, eq(interests.closedAs, "replied"), eq(interests.closedAt, now)));
  const thisReply = and(eq(interestReplies.id, replyId), eq(interestReplies.shopId, input.shopId));

  let transported: Awaited<ReturnType<typeof transportReply>>;
  try {
    transported = await transportReply(
      db,
      {
        shopId: input.shopId,
        replyId,
        route,
        locale,
        shopName: row.shopName,
        body,
        sentBody,
      },
      providers,
    );
    if (transported.delivery === "cannot_be_sent") {
      await db.delete(interestReplies).where(thisReply);
      await release();
      return { status: "refused", reason: "cannot_be_sent" };
    }
  } catch (error) {
    // A provider that threw may still have delivered: the attempt stays, failed.
    await db
      .update(interestReplies)
      .set({ status: "failed", sendErrorCode: "provider_error" })
      .where(thisReply);
    await release();
    throw error;
  }
  const { channel, delivery } = transported;
  if (delivery.status !== "sent") await release();
  await settleReply(db, thisReply, channel, delivery);
  if (delivery.status === "sent") {
    if (quoteCents !== null) {
      await db
        .update(interests)
        .set({
          charterQuoteCents: quoteCents,
          charterQuoteCurrency: row.shopCurrency,
          charterQuotedAt: now,
          charterQuotedByPersonId: input.sentByPersonId,
        })
        .where(scope);
    }
    return { status: "sent", channel, replyId };
  }
  // Ids and codes only.
  log("requests.reply_send_failed", "warn", {
    shopId: input.shopId,
    replyId,
    channel,
    status: delivery.status,
    errorCode: delivery.status === "failed" ? delivery.errorCode : undefined,
  });
  return {
    status: "failed",
    channel,
    replyId,
    reason: delivery.status === "not_configured" ? "not_configured" : "send_failed",
  };
}
