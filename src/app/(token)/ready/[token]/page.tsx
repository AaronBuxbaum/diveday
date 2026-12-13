import type { Metadata } from "next";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { getDb } from "@/db/client";
import { getBookedCard } from "@/features/boarding/ready";
import { connectionForRoute } from "@/features/platform/render-connection";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { theBoatIsHome } from "@/lib/boarding/thread-steps";
import { afterTheDive } from "./_components/AfterTheDive";
import { DiverReadinessPage } from "./_components/DiverReadinessPage";
import { readyDeadLink } from "./_components/dead-link";
import * as ReadyCards from "./_components/ReadyBookedShell";
import { readReadyActions, readyDateActions } from "./_components/ready-date-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = diverTranslator(await requestLocale());
  return {
    title: t("ready.metaTitle"),
    robots: { index: false, follow: false },
  };
}

// `instant = true`: this route has a real static shell. Every request-scoped
// read below sits inside this segment's `loading.tsx` boundary, so the frame
// paints without waiting on the request and the data streams into it —
// and `next build` fails if that ever stops being true.
// See ADR 20260804-instant-navigation.
export const instant = true;

export default async function ReadyTokenPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{
    saved?: string;
    error?: string;
    pay?: string;
    cancelled?: string;
    booked?: string;
    sent?: string;
  }>;
}) {
  await connectionForRoute("/ready/[token]");
  const { token } = await params;
  const { saved, error, pay, cancelled, booked, sent } = await searchParams;
  // A seat was taken in the request that redirected here — this page is the
  // one page after booking now (ADR 20260820-one-page-after-booking). It
  // switches the celebration from "you're ready" to "you're booked" and turns
  // on the two lines that are only ever true in the minutes after a submit.
  //
  // It carries no claim of its own and authorizes nothing: the payment
  // receipt, the checklist, and every other fact on this page are read from
  // the booking, so a hand-edited `?booked=1` moves nothing but which of two
  // congratulations renders.
  const justBooked = booked === "1";
  const db = await getDb();
  // A dead link resolves no shop, so there is no `shops.default_locale` to fall
  // back to — negotiate from the visitor's own device alone for those branches,
  // then re-negotiate below once the shop is known.
  const anonT = diverTranslator(await requestLocale());
  const capability = await verifyBookingCapability(db, { token, purpose: "readiness" });
  if (!capability) {
    return readyDeadLink({ db, token, cancelled, sent, error, anonT });
  }
  const { bookingId, shopId: capabilityShopId, delivered } = capability;
  // Once the boat is home the afterglow is decided first, and the thread's
  // loader below runs only for a diver whose day is not over.
  if (theBoatIsHome({ endsAt: capability.tripEndsAt })) {
    const afterglow = await afterTheDive({
      db,
      token,
      bookingId,
      shopId: capabilityShopId,
      delivered,
    });
    if (afterglow) return afterglow;
  }

  /**
   * **The booked card in the first paint**. Straight after a booking POST the diver used to land on
   * this route's
   * whole-page skeleton until the full loader had read the departure's entire
   * readiness roster, at the one moment they were waiting to be told it
   * worked. The card needs one row: `getBookedCard` reads it, the card paints,
   * and everything else streams in under it behind the thread's own skeleton.
   * Only while the card would be true: a seat or departure already gone, or a
   * boat already home, falls through to the full path, which owns those cards.
   * Never gated on readiness: the card claims a seat, never boarding (see
   * `getBookedCard`), and a held diver reads the hold in the thread under it.
   */
  const found = justBooked
    ? await getBookedCard(db, { shopId: capabilityShopId, bookingId })
    : null;
  const card =
    found && !found.bookingCancelled && !found.departureCancelled && !theBoatIsHome(found.trip)
      ? found
      : null;
  const actionReads = readReadyActions(db, bookingId, capabilityShopId);
  const { dataPromise, partyClaimsPromise } = actionReads;
  const thread = (
    <DiverReadinessPage
      db={db}
      token={token}
      bookingId={bookingId}
      delivered={delivered}
      search={{ saved, error, pay, justBooked }}
      anonT={anonT}
      underBookedHeader={card !== null}
      actionReads={actionReads}
    />
  );
  if (!card) return thread;
  return (
    <ReadyCards.ReadyBookedShell
      card={ReadyCards.withWalletPass(card, token)}
      locale={await requestLocale(card.shop.defaultLocale)}
      dateActions={readyDateActions(dataPromise, partyClaimsPromise)}
    >
      {thread}
    </ReadyCards.ReadyBookedShell>
  );
}
