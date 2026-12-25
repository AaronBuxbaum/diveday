import { RecapWaitingCard } from "@/components/RecapWaitingCard";
import type { AppDb } from "@/db/client";
import { getReadyPageHead } from "@/features/boarding/ready-head";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { HeldAfterDiveCard, NoShowCard } from "./AfterDiveDoors";
import { AfterState } from "./AfterState";
import { readAfterTheDive } from "./after-dive-reads";
import { readyAfterStateProps } from "./after-state-actions";
import { OwnPhotoAndDays } from "./OwnPhotoAndDays";

/**
 * **After the dive, the same link** (ADR 20260827-the-divers-thread, decision
 * 4). Once this diver's day is over, the spine, the packing list and the
 * self-cancel door are about a day that has already happened. The page becomes
 * the afterglow instead: the keepsake, one review ask, and quiet doors.
 * `/recap/[token]` renders exactly this, from its own token.
 *
 * Asked only once the boat is scheduled home, and before the thread's loader:
 * the afterglow reads the seat's head row and the dock, never the readiness
 * engine, payments or the party. Null means the page stays on the thread,
 * which owns a cancelled seat's card too.
 *
 * **Whose day, not just what time it is.** The crew's departure roll call
 * decides it wherever a shop kept one, and the four-hour recap floor where none
 * exists (`readAfterTheDive`).
 *
 * The recap actions are bound to a **recap** token, never to this page's
 * readiness token: the two capabilities are domain-separated on purpose
 * (`src/lib/after-the-dive/recap-links.ts`), and a review form must never hold the power to
 * cancel a booking. Acting on one lands the diver on `/recap`, which renders
 * this same surface.
 */
export async function afterTheDive({
  db,
  token,
  bookingId,
  shopId,
  delivered,
}: {
  db: AppDb;
  token: string;
  bookingId: string;
  shopId: string;
  delivered: boolean;
}) {
  const head = await getReadyPageHead(db, { shopId, bookingId });
  if (!head || head.detail.cancelled) return null;
  const { detail, shop } = head;
  const afterDive = await readAfterTheDive(db, {
    shopId: shop.id,
    tripId: detail.trip.id,
    endsAt: detail.trip.endsAt,
    bookingId,
    identityHeld: head.identityHeld,
  });
  if (!afterDive.afterTheDive) return null;
  const locale = await requestLocale(shop.defaultLocale);
  const t = diverTranslator(locale);
  const shopContact = {
    name: detail.shop.name,
    contactEmail: shop.contactEmail,
    contactPhone: shop.contactPhone,
  };
  // A held seat is decided before the recap is read: its null would read as a no-show.
  if (head.identityHeld) return <HeldAfterDiveCard shop={shopContact} t={t} />;
  const recapState = await afterDive.recap();
  if (recapState.kind === "waiting") return <RecapWaitingCard shop={shopContact} t={t} />;
  const recap = recapState.kind === "recap" ? recapState.data : null;
  if (!recap) return <NoShowCard shop={shopContact} t={t} turnedAway={head.turnedAway} />;
  const after = await readyAfterStateProps({
    db,
    data: recap,
    bookingId,
    locale,
    t,
    token,
    delivered,
  });
  const yourDays = (
    <OwnPhotoAndDays {...{ db, token, bookingId, data: head, delivered, locale, t }} />
  );
  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={detail.shop.timezone}
      namespaces={["recap", "common", "booking", "reviews", "trip"]}
    >
      <AfterState context={{ ...after, yourDays }} />
    </DiverIntlProvider>
  );
}
