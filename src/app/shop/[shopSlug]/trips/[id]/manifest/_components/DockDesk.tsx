import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { leftAboardOpen } from "@/lib/trips/trip-phase";
import type { TripStage } from "@/lib/trips/trip-stages";
import { hasSailed } from "@/lib/trips/trips";
import { addDockRiderAction } from "../dock-rider-actions";
import { DockRiderForm } from "./DockRiderForm";
import { dockRiderDoorOpen } from "./dock-rider-door";
import { LostItemsSection } from "./LostItemsSection";

/**
 * **The dock's own two jobs** (batch 4), under the crew list on the Boat tab.
 * Before the boat leaves: add somebody who turned up to ride along (D6), at
 * the departure checkpoint only, only until the crew says the boat has left,
 * and never on a cancelled departure (`dockRiderDoorOpen`). After it sails:
 * what the crew found aboard (J2). The two never show together, because the
 * one is over before the other begins. "Left aboard" waits for "Heading in"
 * (`leftAboardOpen`): while the boat is still diving,
 * a form for what was found after the trip is a question nobody can answer.
 */
export function DockDesk({
  t,
  locale,
  shop,
  tripId,
  isDeparture,
  trip,
  stage,
  seats,
  paper = false,
}: {
  t: StaffTranslator;
  locale: string;
  /**
   * The shop: its zone says which day a crew word was said on, and Lost and
   * found shows only while the shop keeps that list (the Features page).
   */
  shop: { id: string; timezone: string; lostFoundEnabled: boolean };
  tripId: string;
  isDeparture: boolean;
  trip: { startsAt: Date; endsAt: Date; cancelled?: boolean };
  /** The crew's newest word, whatever its age (`latestTripStage`). */
  stage: { stage: TripStage; recordedAt: Date } | null;
  seats: readonly { bookingId: string; fullName: string }[];
  /**
   * The trip packet's paper (`ManifestPaper`): no rider form, and only what
   * was found aboard, read-only (layer 4 review, dde-a N1).
   */
  paper?: boolean;
}) {
  const now = nowDate();
  const cancelled = trip.cancelled === true;
  const sailed = hasSailed(trip.startsAt, now);
  const atTheDock = !paper && dockRiderDoorOpen({ isDeparture, sailed, stage, cancelled });
  return (
    <>
      {atTheDock ? (
        <div>
          <StaffIntlProvider
            locale={locale}
            timeZone={shop.timezone}
            namespaces={["desk.dockRider", "words.busy.adding"]}
          >
            <DockRiderForm action={addDockRiderAction.bind(null, tripId)} />
          </StaffIntlProvider>
        </div>
      ) : null}
      {shop.lostFoundEnabled ? (
        <LostItemsSection
          t={t}
          locale={locale}
          timeZone={shop.timezone}
          shopId={shop.id}
          tripId={tripId}
          open={leftAboardOpen({ ...trip, now, timeZone: shop.timezone, stage, cancelled })}
          seats={seats.map((seat) => ({ bookingId: seat.bookingId, name: seat.fullName }))}
          paper={paper}
        />
      ) : null}
    </>
  );
}
