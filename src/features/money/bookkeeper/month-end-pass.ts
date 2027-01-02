import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { sendNotification, sendUnderClaim } from "@/db/messages/notifications";
import {
  type NotificationDelivery,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { isWithinSendWindow } from "@/lib/messages/send-window";
import { log } from "@/lib/platform/log";
import { monthKey } from "@/lib/time/calendar";
import { monthEndFiles } from "./month-end-files";
import { bookkeeperMonthDue } from "./rules";
import {
  bookkeeperClaimStands,
  claimBookkeeperMonth,
  keepOnlyNewestBookkeeperStop,
  listBookkeeperShops,
  releaseBookkeeperMonth,
  tellOwnersAboutBookkeeper,
  withdrawBookkeeperClaimStop,
} from "./store";

export type MonthEndPassSummary = {
  due: number;
  sent: number;
  alreadySent: number;
  failed: number;
  /** Claimed, then not sent: the address was cleared or changed while the files were built. */
  skipped: number;
  /** Held because whoever set the address can no longer export the shop's data. */
  setterLapsed: number;
};

/**
 * **The month-end pass** (ADR 20261016-bookkeeper-month-end-email): for each real shop with a
 * bookkeeper address whose month is due (`bookkeeperMonthDue`), claim the month, build the three
 * files the Reports zip holds (`monthEndFiles`), and send them.
 */
export async function sendDueMonthEndEmails(
  db: AppDb,
  options: { now: Date; provider?: NotificationProvider; origin?: string },
): Promise<MonthEndPassSummary> {
  const summary: MonthEndPassSummary = {
    due: 0,
    sent: 0,
    alreadySent: 0,
    failed: 0,
    skipped: 0,
    setterLapsed: 0,
  };
  const { origin = publicAppUrl() } = options;
  for (const shop of await listBookkeeperShops(db)) {
    if (!shop.email || !shop.setByPersonId) continue;
    const due = bookkeeperMonthDue(options.now, shop.timezone, shop.sentMonth);
    if (!due || !isWithinSendWindow(options.now, shop.timezone)) continue;
    summary.due += 1;
    const month = monthKey(due);
    if (!(await canPerson(db, shop.id, shop.setByPersonId, "exportShopData"))) {
      summary.setterLapsed += 1;
      log("bookkeeper.setter_lapsed", "warn", { shopId: shop.id, month });
      continue;
    }
    const claim = await claimBookkeeperMonth(db, {
      shopId: shop.id,
      email: shop.email,
      setByPersonId: shop.setByPersonId,
      month,
    });
    if (!claim) {
      summary.alreadySent += 1;
      continue;
    }
    const claimedEmail = shop.email;
    const release = () =>
      releaseBookkeeperMonth(db, {
        shopId: shop.id,
        month,
        email: claimedEmail,
        claimedUnder: claim.claimedUnder,
        previous: shop.sentMonth,
      });
    const withdrawStop = () =>
      withdrawBookkeeperClaimStop(db, { shopId: shop.id, stopToken: claim.stopToken });
    // Set the moment the send is handed to the provider: from then on the
    // email may be in the inbox, and its stop link must keep working.
    const send = { handedOver: false };
    try {
      await sendUnderClaim(release, async (noteDelivery) => {
        const locale = recipientLocale(null, shop.defaultLocale);
        const files = await monthEndFiles(db, shop, due, options.now, locale);
        if (
          !(await bookkeeperClaimStands(db, {
            shopId: shop.id,
            month,
            email: claimedEmail,
            claimedUnder: claim.claimedUnder,
          }))
        ) {
          summary.skipped += 1;
          await withdrawStop();
          log("bookkeeper.address_changed", "info", { shopId: shop.id, month });
          return;
        }
        send.handedOver = true;
        const delivery = await sendNotification(
          db,
          {
            kind: "bookkeeper_month_end",
            shopId: shop.id,
            to: claimedEmail,
            locale,
            shopName: shop.name,
            month,
            stopUrl: `${origin}/unsubscribe/${claim.stopToken}`,
            attachments: files.map((file) => ({ fileName: file.fileName, content: file.csv })),
          },
          options.provider,
        );
        noteDelivery(delivery);
        if (delivery.status === "sent") {
          summary.sent += 1;
          await keepOnlyNewestBookkeeperStop(db, { shopId: shop.id, stopToken: claim.stopToken });
          await tellOwnersAboutBookkeeper(db, {
            shopId: shop.id,
            what: { event: "sent", email: claimedEmail, month },
            at: options.now,
            origin,
            ...(options.provider ? { provider: options.provider } : {}),
          });
        } else {
          summary.failed += 1;
          if (neverDelivered(delivery)) await withdrawStop();
          log("bookkeeper.send_failed", "warn", {
            shopId: shop.id,
            month,
            status: delivery.status,
          });
        }
      });
    } catch (error) {
      summary.failed += 1;
      // Only a send that never reached the provider gives its link back.
      if (!send.handedOver) await withdrawStop();
      log("bookkeeper.shop_failed", "error", {
        shopId: shop.id,
        month,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }
  return summary;
}

/**
 * **A send the provider certainly did not deliver**: nothing configured to send with, or a refusal
 * of the request itself (4xx, not a timeout) that was not queued to try again.
 */
function neverDelivered(delivery: NotificationDelivery): boolean {
  if (delivery.status === "not_configured") return true;
  if (delivery.status !== "failed" || delivery.retryQueued) return false;
  const status = delivery.httpStatus;
  return status !== undefined && status >= 400 && status < 500 && status !== 408;
}
