import { seatExistingDiverAction, seatNewDiverAction } from "@/app/actions/seat-diver";
import {
  addAgencyListedCardsAction,
  agencyCheckAction,
} from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import type { AppDb } from "@/db/client";
import { markPartyPaidAction, previewPartyPaymentAction } from "../party-payment-actions";
import { pasteListAction } from "../paste-list-actions";
import {
  confirmDiverIdentityAction,
  repointDiverIdentityAction,
  saveRosterEmergencyContactAction,
  splitDiverIdentityAction,
} from "../roster-identity-actions";
import { markPaymentAction } from "../roster-payment-actions";
import {
  addKnownDiverToWaitlistAction,
  addToWaitlistAction,
  carryWaitlistAction,
  createDirectTripInvitationAction,
  invitePastDiverAction,
  removeBookingAction,
  setParticipantTypeAction,
  undoRemoveBookingAction,
  updateBookingDietaryNoteAction,
  updateBookingPickupAction,
} from "../roster-seating-actions";
import { markRosterWaiverInPersonAction, sendNewWaiverAction } from "../roster-waiver-actions";
import { courseRosterActions, trainingMarkRosterActions } from "./course-roster-actions";
import { noteRosterActions } from "./note-roster-actions";
import { seatMoveFor } from "./seat-move";

/**
 * Every server action the Trip page's roster posts to, bound to this
 * departure, plus the one read it needs to offer them: the departures a seat
 * may move to (`seatMoveFor`). Out of the route file so the page only places
 * the roster.
 */
export async function tripRosterActions({
  db,
  shop,
  shopSlug,
  tripId,
  overview: { trip, canConfigure },
  locale,
  now,
  mayRetireRefusal,
}: {
  db: AppDb;
  shop: { id: string; timezone: string };
  shopSlug: string;
  tripId: string;
  /** The departure, and whether this staffer may configure it (`canConfigureTrips`). */
  overview: { trip: { startsAt: Date; course: unknown }; canConfigure: boolean };
  locale: string;
  now: Date;
  mayRetireRefusal: boolean;
}) {
  return {
    addBookingAction: seatNewDiverAction.bind(null, "departure", shopSlug),
    addExistingDiverAction: seatExistingDiverAction.bind(null, "departure", shopSlug),
    pasteListAction: pasteListAction.bind(null, tripId),
    addToWaitlistAction: addToWaitlistAction.bind(null, tripId),
    addKnownToWaitlistAction: addKnownDiverToWaitlistAction.bind(null, tripId),
    createDirectTripInvitationAction: createDirectTripInvitationAction.bind(null, tripId),
    invitePastDiverAction: invitePastDiverAction.bind(null, tripId),
    markRosterWaiverInPersonAction: markRosterWaiverInPersonAction.bind(null, tripId),
    markPaymentAction: markPaymentAction.bind(null, tripId),
    previewPartyPaymentAction: previewPartyPaymentAction.bind(null, tripId),
    markPartyPaidAction: markPartyPaidAction.bind(null, tripId),
    removeBookingAction: removeBookingAction.bind(null, tripId),
    setParticipantTypeAction: setParticipantTypeAction.bind(null, tripId),
    // One door on this tab, desk or not: the arrivals window opens 36 hours
    // ahead, so a confirm made inside it is no evidence the diver was standing
    // at the counter.
    confirmDiverIdentityAction: confirmDiverIdentityAction.bind(null, tripId),
    splitDiverIdentityAction: splitDiverIdentityAction.bind(null, tripId),
    repointDiverIdentityAction: repointDiverIdentityAction.bind(null, tripId),
    sendNewWaiverAction: mayRetireRefusal ? sendNewWaiverAction.bind(null, tripId) : undefined,
    ...courseRosterActions(Boolean(trip.course), tripId),
    ...trainingMarkRosterActions(Boolean(trip.course), canConfigure, tripId),
    ...noteRosterActions(tripId),
    saveRosterEmergencyContactAction: saveRosterEmergencyContactAction.bind(null, tripId),
    updateBookingPickupAction: updateBookingPickupAction.bind(null, tripId),
    updateBookingDietaryNoteAction: updateBookingDietaryNoteAction.bind(null, tripId),
    undoRemoveBookingAction: undoRemoveBookingAction.bind(null, tripId),
    carryWaitlistAction: carryWaitlistAction.bind(null, tripId),
    // The diver record's own check, bound to the shop only: each card names
    // its diver, and the action re-proves card, diver and staffer as it does
    // there (H-20261008-cert-check-extension).
    agencyCheckAction: agencyCheckAction.bind(null, shopSlug),
    agencyListedAction: addAgencyListedCardsAction.bind(null, shopSlug),
    moveSeat: await seatMoveFor({
      db,
      shopId: shop.id,
      shopSlug,
      tripId,
      startsAt: trip.startsAt,
      timeZone: shop.timezone,
      locale,
      now,
    }),
  };
}
