import { expect, it } from "vitest";
import { keysOf } from "@/lib/platform/typed-record";
import { findUnreachedKeys } from "../../scripts/check-bundle-reach.mjs";
import { diverTranslator } from "./messages";
import { staffTranslator } from "./staff-messages";

const SAFETY_WORDS = {
  "manifest.conflicts.missing": "Not back aboard",
  "manifest.conflicts.confirmMissing": "Confirm not back aboard",
  "manifest.conflicts.confirmAshore": "Confirm did not board",
  "manifest.notBackAboardListLabel": "Who is not back aboard",
  "shared.offlineManifest.single.notBackAboardActive": "Not back aboard",
  "shared.rollCallState.notBackAboard": "Not back aboard",
  "manifest.summaryNotBackAboard": "Not back aboard",
  "manifest.deck.complete": "Everyone accounted for",
  "manifest.deck.savedAboard": "Aboard recorded",
  "shared.offlineManifest.list.expiredViewOnly": "Expired — view only",
  "shared.readiness.blockers.certificationMissing": "No certification is on file for this trip.",
  "print.packet.missing":
    "Note the time and mark the position. Do not leave the site. Call the roll again by name. Sound the recall and search the surface, downcurrent first. Call for help on VHF channel 16 without waiting, then on the numbers below, and call the shop.",
  "print.packet.missingHeading": "If someone is missing",
  "manifest.conflicts.ashore": "Did not board",
  "manifest.tapToUndoNotBackAboard": "Tap “Not back aboard” again to undo.",
  "manifest.notBoardedCheckAriaLabel": "Not boarded — tap again to undo",
  "manifest.crewAboardCheckAriaLabel": "Aboard — tap again to undo",
  "manifest.identityWithheldDetails":
    "Their contact, age, and other details wait until the desk confirms who this is.",
  "shared.offlineManifest.discarded.heading": "Offline changes were removed",
  "shared.offlineManifest.list.refreshBeforeRelying": "Refresh before you rely on it",
  "shared.offlineManifest.list.freshnessAllCurrent": "Saved copies are recent.",
  "shared.offlineManifest.reconcile.foreignPending":
    "Pending changes for another shop remain on this device. Sign in to that shop to sync or review them.",
  "shared.offlineManifest.single.record.expiredRecordOnLive":
    "Expired — record on the live manifest",
  "shared.readiness.blockers.certificationPending":
    "Certification is waiting for staff verification.",
  "shared.readiness.blockers.paymentDue": "Payment is outstanding for this trip.",
  "shared.rentalFit.drysuitCardMissing":
    "Dives dry with no drysuit certification on file. Not a block: ask about their drysuit experience (if you have seen them dive dry, record it on their record), or plan an orientation before the first dive.",
  "divers.mergePreview.openMedicalHold":
    "A medical answer on this record still needs a physician’s sign-off.",
  "divers.status.waiverHeld": "A medical answer is with a doctor for sign-off.",
  "divers.details.minorDeclaredNoDateOfBirth":
    "A booking says this diver is under 18, so their waiver needs a parent or guardian’s signature. Add the date of birth to settle it.",
  "trips.fixList.reason.waiverNothingSent": "Waiver unsigned, nothing could be sent",
  "trips.fixList.reason.readinessUnavailable": "Couldn’t check readiness",
  "trips.roster.identityWithheldDetails":
    "Medical and gear details stay hidden until you confirm who this is.",
  "staffing.credentials.missing.captain": "No captain’s license on file",
  "staffing.credentials.missing.instructor": "No instructor rating on file",
  "waiversStaff.signatures.integrityUnsealed": "Can’t be checked for changes",
  "checkIn.noShow.money": "Marking someone not here does not charge or refund anything.",
  "checkIn.noShow.nothing": "Nobody is waiting, and no similar departure has room for them.",
  "checkIn.turnAway.money": "Nothing was charged or refunded.",
  "checkIn.turnAway.noWaitlist": "Nobody is waiting for this seat.",
  "manifest.deck.pendingReceipt": "On this phone · sends with signal",
  "shared.identityCheck.remindersHeld":
    "Reminders and the waiver wait until you confirm who this is.",
  "shared.offlineManifest.reconcile.listAllCaughtUp": "Everything’s sent across these trips.",
  "shared.offlineManifest.single.readFailedHint":
    "Reload this page once. If it still won’t open, use the printed manifest.",
  "divers.mergePreview.birthDateMinorHint":
    "The date you keep decides which releases need a parent or guardian’s signature.",
  "manifest.deck.savedAshore": "Staying ashore recorded",
  "shared.offlineManifest.single.counter.refusedGeneric":
    "DiveDay did not apply this tap. Open the live counter.",
  "trips.roster.certifyMaterialsNote":
    "Materials not marked done; check the agency’s record before certifying.",
  "today.actionKind.uncrewed_departure": "No divemaster",
  "divers.mergePreview.acknowledge":
    "I confirmed with the diver (or their ID) that these records are one person.",
} as const;

const DIVER_SAFETY_WORDS = {
  "party.under18Hint": "A parent or guardian signs the waiver too.",
  "booking.payLater": "Nothing is charged now.",
  "party.juniorDeeperSites":
    "Some sites on this trip go deeper than this limit. The shop will contact you before the trip about whether this boat suits this diver.",
  "party.rememberClearUnconfirmed":
    "This browser could not confirm that the saved details were removed. They may remain on this device.",
} as const;

it("words the crew act on at the rail read exactly as written here", () => {
  const staff = staffTranslator("en-US");
  const keys = keysOf(SAFETY_WORDS);
  expect(Object.fromEntries(keys.map((key) => [key, staff(key)]))).toEqual(SAFETY_WORDS);
});

it("what a diver is promised about signing and paying reads exactly as written here", () => {
  const diver = diverTranslator("en-US");
  const keys = keysOf(DIVER_SAFETY_WORDS);
  expect(Object.fromEntries(keys.map((key) => [key, diver(key)]))).toEqual(DIVER_SAFETY_WORDS);
});

it("every pinned sentence is one the app reads", { timeout: 60_000 }, async () => {
  const unread = new Set([...(await findUnreachedKeys(process.cwd())).values()].flat());
  const pinned = [...keysOf(SAFETY_WORDS), ...keysOf(DIVER_SAFETY_WORDS)];
  expect(pinned.filter((key) => unread.has(key))).toEqual([]);
});
