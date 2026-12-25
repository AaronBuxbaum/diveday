import { buddyBuilderView } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/buddy-builder-view";
import type { DeckRollCall } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/DeckRollCall";
import { emergencyReferenceCopy } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/manifest-copy";
import { offlineManifestPayload } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/offline-payload";
import {
  printedBoatProcedureCopy,
  printedKitRegister,
} from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/PrintedBoatProcedure";
import { manifestPaperIdentity } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/paper-identity";
import { preDepartureCheckView } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/pre-departure-check-view";
import { manifestRollCallProps } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/roll-call-props";
import { stageStripProps } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/stage-strip-props";
import { boatSafetySection } from "@/i18n/boat-safety-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import {
  buildTripManifest,
  type RollCallCheckpoint,
  type RollCallRecord,
} from "@/lib/boarding/manifests";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { emergencyReferenceForDeparture } from "@/lib/safety/emergency-reference";
import { aTripManifest } from "@/test/manifest";
import { withSavedEvidence } from "@/test/saved-roll-call-evidence";
import { aShop } from "@/test/shop";

type DeckView = Parameters<typeof DeckRollCall>[0]["view"];
type DeckActions = DeckView["actions"];
export type DeckRollCallAction = DeckActions["rollCall"];

const LOCALE = "en-US";
const t = staffTranslator(LOCALE);
const NOW = new Date("2026-09-11T12:00:00.000Z");
const STARTS_AT = new Date("2026-09-11T12:30:00.000Z");
const ENDS_AT = new Date("2026-09-11T16:30:00.000Z");

const unexpected = (action: string) => async (): Promise<never> => {
  throw new Error(`the deck view fixture has no ${action} action`);
};

function deckActions(rollCall: DeckRollCallAction, crewRollCall: DeckRollCallAction): DeckActions {
  return {
    rollCall,
    crewRollCall,
    recordDeckCount: unexpected("deck count"),
    recordDiveParticipation: unexpected("dive participation"),
    addPrivateNote: unexpected("private note"),
    markTripCaughtUp: unexpected("caught up"),
    preDepartureCheck: unexpected("pre-departure check"),
    noteSnag: unexpected("snag note"),
    answerSnag: unexpected("snag answer"),
    setTripStage: unexpected("trip stage"),
    missingDiver: {
      startMissingDiverReport: null,
      raiseMissingDiverAlert: null,
      markMissingSubjectFound: null,
      missingAlerted: new Set(),
    },
    medicalAlert: {
      showMedicalAlert: undefined,
      emergencyShowMedicalAlert: undefined,
      printedMedicalAlerts: undefined,
    },
    buddyTeams: {
      formBuddyTeamAction: unexpected("form team"),
      teamUpPartiesAction: unexpected("team up parties"),
      addBuddyTeamMemberAction: unexpected("add team member"),
      removeBuddyTeamMemberAction: unexpected("remove team member"),
      dissolveBuddyTeamAction: unexpected("dissolve team"),
    },
  };
}

function boardedAtTheDock<T extends { rollCall?: RollCallRecord }>(person: T): T {
  return person.rollCall
    ? { ...person, rollCall: { ...person.rollCall, state: "boarded", evidenceConflict: false } }
    : person;
}

export function aDeckView({
  divers,
  crew = [],
  checkpoint = "departure",
  cancelled = null,
  rollCall = unexpected("roll call"),
  crewRollCall = unexpected("crew roll call"),
}: {
  divers: TripManifest["divers"];
  crew?: TripManifest["crew"];
  checkpoint?: RollCallCheckpoint;
  cancelled?: DeckView["cancelled"];
  rollCall?: DeckRollCallAction;
  crewRollCall?: DeckRollCallAction;
}): DeckView {
  const shop = aShop({ slug: "blue-mantis" });
  const trip = {
    ...aTripManifest().trip,
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    cancelled: cancelled !== null,
  };
  const manifest = buildTripManifest({ trip, checkpoint, divers, crew });
  const departureManifest =
    checkpoint === "departure"
      ? manifest
      : buildTripManifest({
          trip,
          checkpoint: "departure",
          divers: divers.map(boardedAtTheDock),
          crew: crew.map(boardedAtTheDock),
        });
  const completeManifests: DeckView["completeManifests"] =
    checkpoint === "departure" ? [manifest] : [departureManifest, manifest];
  const isDeparture = checkpoint === "departure";
  const actions = deckActions(rollCall, crewRollCall);
  const offlineRoster = {
    manifests: completeManifests,
    erasureEpoch: 0,
    snapshotRevision: 1,
    windows: undefined,
  };
  const boatCheck = {
    checklistItems: [],
    checklistChecks: new Map(),
    snags: [],
    offlineRoster,
  };
  const partyPlan: DeckView["partyPlan"] = {
    departure: { course: null },
    members: new Map(),
    parties: new Map(),
    teamable: [],
    ageUnconfirmed: [],
    left: [],
    alone: [],
    names: new Map(),
  };
  const buddy = buddyBuilderView({
    manifest,
    buddyTeamsList: [],
    buddyError: undefined,
    partyPlan,
    locale: LOCALE,
    t,
  });
  const emergencyCopy = emergencyReferenceCopy(t);
  const emergencyReference = emergencyReferenceForDeparture(shop.emergencyReference, null);
  const stageStrip = { stage: null, meetingWindows: undefined };
  const diveParticipation: DeckView["diveParticipation"] = new Map();
  return {
    status: "ready",
    readCompletedAt: NOW.getTime(),
    renderErasureEpoch: 0,
    completeManifests,
    boatSafety: boatSafetySection(t, LOCALE, null),
    offlineRoster,
    buddyTeamsList: [],
    bookingNotes: [],
    diverNotes: [],
    boatCheck,
    deckCounts: new Map(),
    diveParticipation,
    plannedDives: [],
    executedDives: [],
    liveDiveSites: [],
    catchUp: { mark: null, events: [] },
    diveIntents: [],
    stageStrip,
    meetingPoint: null,
    reader: {
      mayStartIncidentReport: false,
      alerted: new Set(),
      openAlerts: 0,
      mayReadMedicalAlerts: false,
      mayEmergencyReadMedicalAlerts: false,
    },
    vessel: null,
    kitRecord: null,
    siteHistory: new Map(),
    partyPlan,
    cancelled,
    fieldGuides: new Map(),
    loggedSightings: [],
    shopPickedSpecies: [],
    departureManifest,
    checkpoint,
    isDeparture,
    manifest,
    actionContext: { tripId: trip.id, checkpoint },
    actions,
    buddy,
    emergencyCopy,
    emergencyReference,
    rollCall: manifestRollCallProps({
      idPrefix: undefined,
      manifest,
      checkpoint,
      isDeparture,
      shopSlug: shop.slug,
      tripId: trip.id,
      locale: LOCALE,
      timezone: shop.timezone,
      notesByBooking: new Map(),
      todayTrailBySubject: new Map(),
      rollCallClosed: cancelled === "closed",
      actions,
      buddyTeamLabel: buddy.buddyTeamLabel,
      shopName: shop.name,
      diveParticipation,
      t,
    }),
    boatPaper: {
      idPrefix: undefined,
      reference: emergencyReference,
      emergencyCopy,
      copy: printedBoatProcedureCopy(t),
      kitRegister: printedKitRegister(null, t, LOCALE),
    },
    checklistProps: {
      idPrefix: undefined,
      action: actions.preDepartureCheck,
      atDeparture: isDeparture,
      ...preDepartureCheckView({ ...boatCheck, locale: LOCALE, timeZone: shop.timezone, t }),
    },
    stage: stageStripProps(t, {
      manifests: completeManifests,
      shopSlug: shop.slug,
      ...stageStrip,
      now: NOW,
      timeZone: shop.timezone,
      locale: LOCALE,
    }),
    dockDesk: {
      t,
      shop,
      tripId: trip.id,
      isDeparture,
      trip,
      stage: stageStrip.stage,
      seats: manifest.divers,
    },
    paperIdentity: manifestPaperIdentity({
      shop,
      trip,
      vessel: null,
      checkpoint,
      locale: LOCALE,
      t,
      printedBy: "Keiko Tanaka",
    }),
  };
}

export function aDeckPayload(view: DeckView): OfflineManifestPayload {
  const shop = aShop({ slug: "blue-mantis" });
  return withSavedEvidence(
    offlineManifestPayload({
      roster: view.offlineRoster,
      shop: { ...shop, emergencyReference: view.emergencyReference },
      ...view.boatCheck,
      boatSafety: view.boatSafety,
      meetingWindows: undefined,
      locale: LOCALE,
      t,
    }),
  );
}
