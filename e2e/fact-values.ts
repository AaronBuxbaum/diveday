import { z } from "zod";

const trip = z.object({ tripId: z.string() });
const token = z.object({ token: z.string() });
const path = z.object({ path: z.string() });
const namedTrip = z.object({ tripId: z.string(), name: z.string() });
const squareReceipt = z.object({ orderId: z.string(), paymentId: z.string() });

const groupList = z.object({
  leaderPath: z.string(),
  joinPath: z.string(),
  boatPath: z.string(),
  diverPath: z.string().nullable(),
});

const schemas = {
  bookingCheckout: z.object({
    sessionId: z.string(),
    stripeAccountId: z.string(),
    amountCents: z.number(),
  }),
  chargeToRoomInvoice: z.object({ orderId: z.string() }),
  demoPreview: z.object({ id: z.string(), shopSlug: z.string() }),
  diverSignIn: token,
  groupListLinks: groupList,
  groupListScene: groupList.extend({ diverPath: z.string() }),
  openPackageInvoice: z.object({
    invoiceId: z.string(),
    stripeAccountId: z.string(),
    amountCents: z.number(),
  }),
  accountToken: token,
  blockedAboard: trip,
  blockedMinor: z.object({ bookingId: z.string(), tripId: z.string() }),
  boatOnTheWater: trip,
  boatPhoto: z.object({
    boat: z.object({ id: z.string(), name: z.string() }),
    trip: z.object({ id: z.string() }),
  }),
  boatSafety: trip,
  bookingHandoff: z.object({ href: z.string() }),
  cashReceipt: namedTrip,
  causalRollCallConflict: z.object({
    tripId: z.string(),
    fullName: z.string(),
    evidenceIds: z.array(z.string()),
  }),
  checkedInBlocked: z.object({ tripId: z.string(), personName: z.string() }),
  collectionBilling: z.object({
    currency: z.string(),
    currentCents: z.number(),
    priorCreditCents: z.number(),
  }),
  contactEmailConfirmation: token,
  courtesyEmailUnsubscribe: token,
  crewClash: z.object({ tripId: z.string(), otherTitle: z.string(), date: z.string() }),
  crewClashSailed: z.object({ tripId: z.string() }),
  disconnectedSquareReceipt: squareReceipt,
  diverPhotoReadiness: z.object({ delivered: z.string(), redirect: z.string() }),
  droppedRental: z.object({ fullName: z.string() }),
  dualRoleManifest: z.object({
    tripId: z.string(),
    personId: z.string(),
    fullName: z.string(),
    passengers: z.number(),
    crew: z.number(),
    physicalTotal: z.number(),
  }),
  executedDepth: trip,
  expiredGroupHoldLedger: token,
  farStation: z.object({ siteId: z.string(), name: z.string(), slug: z.string() }),
  fiveDivePrint: trip,
  flySafeFollowUp: z.object({ tripId: z.string(), otherTripId: z.string() }),
  futureCrew: z.object({
    tripId: z.string(),
    uncrewedTripId: z.string(),
    issueDate: z.string(),
  }),
  gearConcern: z.object({ gearItemId: z.string(), label: z.string() }),
  groupHoldLedger: z.object({ tripId: z.string(), token: z.string() }),
  identityHeld: z.object({ diver: z.string(), tripId: z.string() }),
  interestUnsubscribe: token,
  introOverRatio: z.object({
    tripId: z.string(),
    title: z.string(),
    asker: z.string(),
    date: z.string(),
  }),
  manifestOverCapacity: trip,
  mergeCandidates: z.object({ sourceId: z.string(), candidateIds: z.array(z.string()) }),
  mixedBoat: z.object({ tripId: z.string(), snorkeler: z.string(), rider: z.string() }),
  mixedCashReceipt: namedTrip,
  mixedDeposit: namedTrip,
  mixedDepth: trip,
  mixedTraining: z.object({ tripId: z.string(), otherTripId: z.string() }),
  moveBlocked: z.object({ tripId: z.string(), title: z.string() }),
  operationalTrust: z.object({
    tripId: z.string(),
    boatId: z.string(),
    boatName: z.string(),
    replacementBoatId: z.string(),
    replacementBoatName: z.string(),
    limit: z.number(),
    aboard: z.number(),
    crewName: z.string(),
    crewId: z.string(),
    seats: z.array(
      z.object({
        bookingId: z.string(),
        personId: z.string(),
        fullName: z.string(),
        participantType: z.enum(["diver", "snorkeler", "rider"]),
      }),
    ),
  }),
  operationsVisual: z.object({
    sourceTripId: z.string(),
    personId: z.string(),
    activityId: z.string(),
    orderId: z.string(),
    creditDelivered: z.string(),
    creditRedirect: z.string(),
  }),
  partyWaiverCapacity: z.object({ tripId: z.string(), capacity: z.number() }),
  publicStaffProfile: z.object({
    tripId: z.string(),
    courseSlug: z.string(),
    firstName: z.string(),
    description: z.string(),
  }),
  rehearsal: trip,
  rentalLookup: z.object({
    personId: z.string(),
    tankTarget: z.string(),
    suitTarget: z.string(),
    sizeTarget: z.string(),
  }),
  returnedConservationRecap: trip,
  runningLate: trip,
  secondarySharedPhoto: z.object({ bookingId: z.string() }),
  setupLink: path,
  signedInDiver: z.object({ token: z.string(), email: z.string(), tripId: z.string() }),
  todayCatchUp: z.object({ personName: z.string(), tripTitle: z.string() }),
  uncountedSeat: z.object({ tripId: z.string(), personName: z.string() }),
  unitsNeedingCare: trip,
  visualLink: path,
  waiverRequestLink: path,
};

type FactValues = { [Name in keyof typeof schemas]: z.output<(typeof schemas)[Name]> };

const parsers: { [Name in keyof FactValues]: z.ZodType<FactValues[Name]> } = schemas;

export function factValue<Name extends keyof FactValues>(
  values: unknown,
  name: Name,
): FactValues[Name] {
  const answered = z.record(z.string(), z.unknown()).parse(values);
  const parsed = parsers[name].safeParse(answered[name]);
  if (parsed.success) return parsed.data;
  throw new Error(`the ${name} fact answered nothing usable: ${parsed.error.message}`);
}
