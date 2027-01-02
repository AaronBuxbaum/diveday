import { Suspense } from "react";
import { FlashParams } from "@/components/FlashParams";
import { ShopNotice } from "@/components/ui/outcome";
import { noticeRole } from "@/components/ui/tone";
import type { AppDb } from "@/db/client";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { isDiveDay } from "@/lib/boarding/thread-steps";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { terminalCardIn } from "../terminal-card";
import { releasedSeat } from "./AfterDiveDoors";
import { cancelledNoticeForReady } from "./CancelledNotice";
import { UnavailableReadyLink } from "./ExpiredLink";
import { OwnPhotoAndDays } from "./OwnPhotoAndDays";
import * as ReadyCards from "./ReadyBookedShell";
import { ReadyThreadPage } from "./ReadyMasthead";
import { ReadyOfflineCopy } from "./ReadyOfflineCopy";
import { type ReadyActionReads, readyDateActions } from "./ready-date-actions";
import { READY_NOTICES } from "./ready-notices";
import { readyThreadBody } from "./ready-thread-body";

/**
 * The page for a verified booking: the full loader, the terminal cards a
 * cancelled seat or a finished day gets, and the thread.
 *
 * `underBookedHeader` is the booked fast path in page.tsx: the card, the shell and
 * the provider have already painted, so this renders only what sits under
 * them. The fast path declines whenever a terminal card could apply, so in
 * that mode those branches are reached only by a race with a staff cancel.
 */
export async function DiverReadinessPage({
  db,
  token,
  bookingId,
  delivered,
  search: { saved, error, pay, justBooked },
  anonT,
  underBookedHeader,
  actionReads: { dataPromise, partyClaimsPromise, groupClaimPromise },
}: {
  db: AppDb;
  token: string;
  bookingId: string;
  delivered: boolean;
  search: { saved?: string; error?: string; pay?: string; justBooked: boolean };
  anonT: DiverTranslator;
  underBookedHeader: boolean;
  actionReads: ReadyActionReads;
}) {
  const alone = terminalCardIn(underBookedHeader, token);
  const data = await dataPromise;
  if (!data) return alone(<UnavailableReadyLink t={anonT} />);

  const { detail, shop } = data;
  const locale = await requestLocale(shop.defaultLocale);
  const t = diverTranslator(locale);

  if (data.kind === "cancelled") {
    // The shop took this seat off the boat and this diver still holds a live link: the read above
    // won a race against the capability revoke.
    alone(null);
    return cancelledNoticeForReady(db, data, bookingId, locale, t);
  }

  /**
   * The shop's own published identity, in the shape the terminal notices below hand to
   * `ExpiredLinkCard`.
   */
  const { contactEmail, contactPhone } = shop;
  const shopContact = { name: detail.shop.name, contactEmail, contactPhone };

  if (data.kind === "released")
    return releasedSeat(db, { shopId: shop.id, bookingId, locale, shop: shopContact, t });

  const yourDays =
    data.kind === "live" ? (
      <OwnPhotoAndDays
        {...{ db, token, bookingId, delivered, locale, t }}
        data={{ shop, detail, identityHeld: false }}
      />
    ) : null;

  const notice = noticeFromParam(
    saved ? `saved-${saved}` : error ? `error-${error}` : pay ? `pay-${pay}` : undefined,
    READY_NOTICES,
  );

  /**
   * The departure is today. From 00:00 in the shop's own zone, not twenty-four
   * hours out: the night before, this page is a plan; on the day it is a
   * morning, and the dock call is the only number on it that matters.
   */
  const diveDay = isDiveDay({
    startsAt: detail.trip.startsAt,
    endsAt: detail.trip.endsAt,
    timeZone: detail.shop.timezone,
  });

  const threadBody = readyThreadBody({
    db,
    token,
    bookingId,
    delivered,
    data,
    locale,
    t,
    search: { saved, pay, justBooked },
    diveDay,
    yourDays,
    reads: { partyClaimsPromise, groupClaimPromise },
  });

  /**
   * What sits under the opening: the one-shot flash cleanup, the notice, the device memory of who
   * just booked, and the thread.
   */
  const below = (
    <>
      <FlashParams params={["saved", "error", "pay", "booked"]} />
      {notice ? (
        <div className="mt-6">
          <ShopNotice tone={notice.tone} role={noticeRole(notice.tone)}>
            {t(notice.key)}
          </ShopNotice>
        </div>
      ) : null}
      <DiverIntlProvider
        locale={locale}
        timeZone={detail.shop.timezone}
        namespaces={["ready.keptCopy"]}
      >
        <ReadyOfflineCopy />
      </DiverIntlProvider>
      <Suspense fallback={<ReadyCards.ReadyThreadFallback />}>{threadBody}</Suspense>
    </>
  );

  return underBookedHeader ? (
    below
  ) : (
    <ReadyThreadPage
      data={ReadyCards.withWalletPass(data, token)}
      locale={locale}
      t={t}
      dateActions={readyDateActions(dataPromise, partyClaimsPromise)}
    >
      {below}
    </ReadyThreadPage>
  );
}
