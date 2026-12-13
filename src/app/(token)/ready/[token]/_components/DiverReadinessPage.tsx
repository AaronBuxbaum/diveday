import { Suspense } from "react";
import { FlashParams } from "@/components/FlashParams";
import { ShopNotice } from "@/components/ui/outcome";
import { noticeRole } from "@/components/ui/tone";
import type { AppDb } from "@/db/client";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { isDiveDay } from "@/lib/boarding/thread-steps";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { terminalCardIn } from "../terminal-card";
import { releasedSeat } from "./AfterDiveDoors";
import { cancelledNoticeForReady } from "./CancelledNotice";
import { UnavailableReadyLink } from "./ExpiredLink";
import { OwnPhotoAndDays } from "./OwnPhoto";
import * as ReadyCards from "./ReadyBookedShell";
import { ReadyThreadPage } from "./ReadyMasthead";
import { ReadyOfflineCopy } from "./ReadyOfflineCopy";
import { type ReadyActionReads, readyDateActions } from "./ready-date-actions";
import { READY_NOTICES } from "./ready-notices";
import { readyOfflineWords } from "./ready-offline-words";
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
  const yourDays = <OwnPhotoAndDays {...{ db, token, bookingId, data, delivered, locale, t }} />;

  if (detail.cancelled) {
    // The shop took this seat off the boat and this diver still holds a live
    // link: the read above won a race against the capability revoke. Rare, and
    // the one path a diver learns from this page, not the shop. Money is read
    // from the payment row. `alone(null)` is the exit under the booked header.
    return alone(null) ?? cancelledNoticeForReady(db, data, bookingId, locale, t);
  }

  /**
   * The shop's own published identity, in the shape the terminal notices below
   * hand to `ExpiredLinkCard`. A live token has already resolved the shop, and
   * a diver holding a phone on a day that went wrong needs somebody to ask.
   */
  const { contactEmail, contactPhone } = shop;
  const shopContact = { name: detail.shop.name, contactEmail, contactPhone };

  if (data.seatReleased) return releasedSeat(db, shop.id, bookingId, locale, shopContact, t);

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
   * What sits under the opening: the one-shot flash cleanup, the notice, the
   * device memory of who just booked, and the thread. Under the booked card
   * (`underBookedHeader`) this is the whole of what this function renders: the
   * card, the shell and the provider already painted from the booking's own row.
   */
  const below = (
    <>
      {/* `booked` among them: the celebration is the moment a seat was taken,
          not a property of the link. Leaving it in the URL would replay
          "You've got a seat" every time a diver reopened this page from
          their history three days later. */}
      <FlashParams params={["saved", "error", "pay", "booked"]} />
      {notice ? (
        <div className="mt-6">
          <ShopNotice tone={notice.tone} role={noticeRole(notice.tone)}>
            {t(notice.key)}
          </ShopNotice>
        </div>
      ) : null}
      {/* Keep the server's offline snapshot on the phone, on both openings. */}
      <ReadyOfflineCopy copy={readyOfflineWords(t)} />
      {/* The spine, the arrival card, the packing list and the cancel door
          read seven more things between them, and arrive behind a body-shaped
          fallback rather than holding the opening above them (UX audit #5). */}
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
