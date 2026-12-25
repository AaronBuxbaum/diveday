import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import { getTripManifests } from "@/db/boarding/manifests";
import { listStaff } from "@/db/trips/trips";
import { createTrip } from "@/db/trips/trips-create";
import { seatDiver } from "@/features/bookings/seat-diver";
import { verifyRollCallWitness } from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { fileScopedShopContext } from "@/test/db";
import { insertTripAssignment } from "@/test/rows";
import { buildOfflineManifestCopies } from "./payload";
import {
  offerLiveRecount,
  offerLiveRecounts,
  readRosterAssignments,
  rollCallWitnessesOf,
  rosterWitness,
} from "./roster-witnesses";
import {
  issueOfflineManifestSnapshot,
  readOfflineManifestRoster,
  readOfflineManifestRosterWithWindows,
} from "./store";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000000";
const copy = {
  shopId: "11111111-1111-4111-8111-111111111111",
  tripId: "22222222-2222-4222-8222-222222222222",
  snapshotId: "33333333-3333-4333-8333-333333333333",
  meetingDay: 1,
  meetingGeneration: 4,
};
const scope = { ...copy, checkpoint: "departure" as const };
const seat = {
  subjectKind: "seat" as const,
  subjectId: "44444444-4444-4444-8444-444444444444",
  assignmentGeneration: 2,
  originalPersonId: "55555555-5555-4555-8555-555555555555",
};
const seen = (overrides: Partial<RollCallCausalContext> = {}): RollCallCausalContext => ({
  meetingDay: 1,
  observedEvidenceIds: [],
  conflict: false,
  orderingUnknown: false,
  unknownMeetingDay: false,
  evidence: [],
  ...overrides,
});
const evidence = (count: number) =>
  Array.from({ length: count }, (_, index) => `server:${NOBODY.slice(0, -4)}${1000 + index}`);

describe("the proof of what a roster showed for one person", () => {
  it("proves the seat, its person, its generation and everything seen, up to the longest list", () => {
    const observedEvidenceIds = evidence(200);
    const witness = rosterWitness(scope, seat, seen({ observedEvidenceIds }));
    if (!witness) throw new Error("no witness");
    expect(verifyRollCallWitness(witness, { ...scope, ...seat })).toEqual({
      snapshotId: copy.snapshotId,
      meetingDay: copy.meetingDay,
      meetingGeneration: 4,
      assignmentGeneration: 2,
      frontier: observedEvidenceIds,
      originalPersonId: seat.originalPersonId,
    });
  });

  it.each([
    ["the seat has no assignment", { ...seat, assignmentGeneration: undefined }, seen()],
    ["nothing was read for the person", seat, undefined],
    ["a mark's meeting day is unknown", seat, seen({ unknownMeetingDay: true })],
    ["the marks are for another meeting day", seat, seen({ meetingDay: 0 })],
    ["there is more evidence than fits", seat, seen({ observedEvidenceIds: evidence(201) })],
  ])("gives none when %s", (_case, subject, context) => {
    expect(rosterWitness(scope, subject, context)).toBeNull();
    const before = structuredClone(context);
    offerLiveRecount(scope, { ...subject, assignmentGeneration: undefined }, context);
    expect(context).toEqual(before);
  });
});

describe("with proofs on", () => {
  beforeEach(() => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1"));
  afterEach(() => vi.unstubAllEnvs());

  async function boat() {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Proved roster",
      startsAt: new Date("2099-11-01T09:00:00.000Z"),
      endsAt: new Date("2099-11-01T13:00:00.000Z"),
      capacity: 6,
      plannedDives: 1,
    });
    const [staff] = await listStaff(db, shop.id);
    if (!trip || !staff) throw new Error("fixture missing");
    await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: staff.person.id });
    const seated = await seatDiver(db, {
      participantType: "diver",
      shopId: shop.id,
      tripId: trip.id,
      actorPersonId: staff.person.id,
      diver: { fullName: "Ari Moss", email: "ari-moss@example.com" },
      entry: "roster",
      refusals: "coarse",
    });
    if (!seated.ok) throw new Error("not seated");
    return { db, shop, trip, crewId: staff.person.id, bookingId: seated.bookingId };
  }

  it("a saved copy carries one for every seat and crew member at every checkpoint", async () => {
    const { db, shop, trip, crewId, bookingId } = await boat();
    const { payloads } = await buildOfflineManifestCopies(db, shop, crewId, [trip.id]);
    expect(Object.keys(payloads[0]?.rollCallWitnesses ?? {}).sort()).toEqual([
      `crew:${crewId}:after_dive_1`,
      `crew:${crewId}:departure`,
      `seat:${bookingId}:after_dive_1`,
      `seat:${bookingId}:departure`,
    ]);
  });

  it("a crew member's proof names the first assignment, which a crew change replaces whole", async () => {
    const { db, shop, trip, crewId } = await boat();
    const manifests = await getTripManifests(db, shop.id, trip.id);
    const assignments = await readRosterAssignments(db, shop.id, trip.id);
    const ids = { ...copy, shopId: shop.id, tripId: trip.id, meetingDay: 0 };
    const crew = { subjectKind: "crew" as const, subjectId: crewId };
    const witness = rollCallWitnessesOf(ids, manifests ?? [], assignments)[
      `crew:${crewId}:departure`
    ];
    expect(
      verifyRollCallWitness(witness, { ...ids, checkpoint: "departure", ...crew }),
    ).toMatchObject({ assignmentGeneration: 0 });
  });

  it("names nobody in the proof of a seat whose identity is withheld", async () => {
    const { db, shop, trip, bookingId } = await boat();
    const manifests = await getTripManifests(db, shop.id, trip.id);
    if (!manifests) throw new Error("no manifests");
    const assignments = await readRosterAssignments(db, shop.id, trip.id);
    const ids = { ...copy, shopId: shop.id, tripId: trip.id, meetingDay: 0 };
    const personProved = (identityWithheld: boolean) => {
      const [dock] = manifests;
      const divers = dock.divers.map((diver) => ({ ...diver, identityWithheld }));
      const witness = rollCallWitnessesOf(ids, [{ ...dock, divers }], assignments)[
        `seat:${bookingId}:departure`
      ];
      return verifyRollCallWitness(witness, {
        ...ids,
        checkpoint: "departure",
        subjectKind: "seat",
        subjectId: bookingId,
      })?.originalPersonId;
    };
    expect(personProved(false)).toBe(manifests[0].divers[0].personId);
    expect(personProved(true)).toBeUndefined();
  });

  it("proves nobody who is no longer on the boat", async () => {
    const { db, shop, trip } = await boat();
    const manifests = await getTripManifests(db, shop.id, trip.id);
    const nobody = { seats: new Map(), crew: new Map() };
    expect(rollCallWitnessesOf({ ...copy, meetingDay: 0 }, manifests ?? [], nobody)).toEqual({});
  });

  it.each([
    ["owes a recount", { recountRequired: true }, true],
    ["owes a review", { historicalReviewRequired: true }, true],
    ["owes nothing", {}, false],
    ["is counted again with no person on the seat", { recountRequired: true, personId: "" }, false],
  ])("a diver who %s", async (_case, owed, offered) => {
    const { db, shop, trip } = await boat();
    const manifests = await getTripManifests(db, shop.id, trip.id);
    if (!manifests) throw new Error("no manifests");
    const assignments = await readRosterAssignments(db, shop.id, trip.id);
    const [dock] = manifests;
    const divers = dock.divers.map((diver) => ({ ...diver, rollCallContext: seen(), ...owed }));
    offerLiveRecounts(copy, [{ ...dock, divers }], assignments);
    expect(divers.map((diver) => "liveRecountProof" in diver.rollCallContext)).toEqual([offered]);
  });

  it("the page offers a live recount for crew, and for a diver only when one is owed", async () => {
    const { db, shop, trip } = await boat();
    const roster = await readOfflineManifestRosterWithWindows(db, shop.id, trip.id);
    const [dock] = roster?.manifests ?? [];
    expect(dock?.crew[0]?.rollCallContext?.liveRecountProof).toMatchObject({ meetingDay: 0 });
    expect(dock?.divers[0]?.rollCallContext).not.toHaveProperty("liveRecountProof");
  });

  it("the page offers no live recount while proofs are off", async () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "0");
    const { db, shop, trip } = await boat();
    const roster = await readOfflineManifestRosterWithWindows(db, shop.id, trip.id);
    const [dock] = roster?.manifests ?? [];
    expect(dock?.crew[0]?.rollCallContext).toBeDefined();
    expect(dock?.crew[0]?.rollCallContext).not.toHaveProperty("liveRecountProof");
  });
});

it("reads no roster for a shop or a departure that is not there", async () => {
  const { db, shop } = ctx;
  expect(await readOfflineManifestRoster(db, NOBODY, NOBODY)).toBeNull();
  expect(await readOfflineManifestRoster(db, shop.id, NOBODY)).toBeNull();
  expect(await readOfflineManifestRosterWithWindows(db, NOBODY, NOBODY)).toBeNull();
  expect(await readOfflineManifestRosterWithWindows(db, shop.id, NOBODY)).toBeNull();
  const readAt = { erasureEpoch: 0, snapshotRevision: 0 };
  expect(await issueOfflineManifestSnapshot(db, NOBODY, NOBODY, readAt)).toEqual({
    ok: false,
    reason: "not_found",
  });
});
