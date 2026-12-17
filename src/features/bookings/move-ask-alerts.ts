import { and, eq, isNull } from "drizzle-orm";
import { roleLogins } from "@/db/accounts/owner-logins";
import type { AppDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { bookings, inboundMessages, shops, trips } from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { moveAskAlertDue } from "@/lib/messages/inbox";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";

export type MoveAskAlertOutcome =
  | { status: "not_soon" | "demo" | "no_origin" | "not_found" | "failed" }
  | { status: "sent"; sent: number; failed: number };

/**
 * An "Ask to move" filed within a day of its boat (`moveAskAlertDue`) emails owners and managers, once per filing (`move_ask_soon`'s key). Rehearsals and demo shops send nothing.
 * The mail names the departure and links the Inbox; who asked stays behind sign-in. Never throws: the ask is already filed.
 */
export async function alertStaffToMoveAsk(
  db: AppDb,
  input: {
    shopId: string;
    messageId: string;
    now: Date;
    origin?: string | null;
    provider?: NotificationProvider;
  },
): Promise<MoveAskAlertOutcome> {
  try {
    const [ask] = await db
      .select({
        askedAt: inboundMessages.receivedAt,
        tripTitle: trips.title,
        startsAt: trips.startsAt,
        shopName: shops.name,
        shopSlug: shops.slug,
        timezone: shops.timezone,
        defaultLocale: shops.defaultLocale,
        isDemo: shops.isDemo,
      })
      .from(inboundMessages)
      .innerJoin(
        bookings,
        and(eq(bookings.id, inboundMessages.bookingId), eq(bookings.shopId, input.shopId)),
      )
      .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
      .innerJoin(shops, eq(shops.id, input.shopId))
      .where(
        and(
          eq(inboundMessages.id, input.messageId),
          eq(inboundMessages.shopId, input.shopId),
          eq(inboundMessages.channel, "page"),
          isNull(inboundMessages.answeredAt),
          isNull(inboundMessages.deletedAt),
          notRehearsal(trips),
        ),
      )
      .limit(1);
    if (!ask) return { status: "not_found" };
    if (!moveAskAlertDue(ask.startsAt, input.now)) return { status: "not_soon" };
    if (ask.isDemo) return { status: "demo" };
    const origin = input.origin === undefined ? publicAppUrl() : input.origin;
    if (!origin) return { status: "no_origin" };

    const recipients = await roleLogins(db, input.shopId, ["owner", "manager"]);

    const outcome = { sent: 0, failed: 0 };
    for (const person of recipients) {
      const delivery = await sendNotification(
        db,
        {
          kind: "move_ask_soon",
          shopId: input.shopId,
          personId: person.personId,
          messageId: input.messageId,
          to: person.email,
          locale: recipientLocale(person.locale, ask.defaultLocale),
          recipientName: person.fullName,
          shopName: ask.shopName,
          tripTitle: ask.tripTitle,
          startsAt: ask.startsAt,
          timezone: ask.timezone,
          inboxUrl: `${origin}${shopPath(ask.shopSlug, "inbox")}`,
          askedAt: ask.askedAt,
        },
        input.provider,
      );
      if (delivery.status === "sent") outcome.sent += 1;
      else outcome.failed += 1;
    }
    // Ids and counts only.
    log("move_ask.staff_alerted", "info", { shopId: input.shopId, ...outcome });
    return { status: "sent", ...outcome };
  } catch (error) {
    log("move_ask.alert_failed", "error", {
      shopId: input.shopId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return { status: "failed" };
  }
}
