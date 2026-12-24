import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { tripRequirements, tripsWithDeleted } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTrip } from "@/db/trips/trips";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { manifestPhysicalCounts, rollCallRowState } from "@/lib/boarding/manifests";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { insertTripAssignment } from "@/test/rows";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { clearAnswers } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifests, listUnaccountedForByTrip, recordCrewRollCall, recordRollCall } from ".";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const ctx = fileScopedShopContext();
const MINUTE = 60_000;

const CHECKPOINTS = ["departure", "after_dive_1"] as const;
type Checkpoint = (typeof CHECKPOINTS)[number];
type Word = "aboard" | "ashore" | null;

const SUBJECTS = ["ready guest", "unsigned guest", "crew"] as const;
type Subject = (typeof SUBJECTS)[number];
const GUESTS = ["ready guest", "unsigned guest"] as const satisfies readonly Subject[];
type Guest = (typeof GUESTS)[number];

type DeskWord = "turn away" | "no-show";
type Person = { departure: Word; after_dive_1: Word; gone: DeskWord | null };
type State = Record<Subject, Person>;
type EventIds = Record<Subject, Record<Checkpoint, string | null>>;

type RailDoor =
  | { kind: "mark"; subject: Subject; checkpoint: Checkpoint; word: "aboard" | "ashore" }
  | { kind: "undo"; subject: Subject; checkpoint: Checkpoint };
type DeskDoor = { kind: DeskWord; subject: Guest };
type Door = RailDoor | DeskDoor;

const atTheDesk = (door: Door): door is DeskDoor =>
  door.kind === "turn away" || door.kind === "no-show";

type World = {
  shopId: string;
  tripId: string;
  recorderId: string;
  crewId: string;
  bookingIds: Record<Guest, string>;
};

const isGuest = (subject: Subject): subject is Guest => subject !== "crew";

function doorsFrom(
  state: State,
  checkpoints: readonly Checkpoint[],
  desk: boolean,
  marked: readonly Subject[],
): Door[] {
  return SUBJECTS.flatMap((subject): Door[] => {
    const person = state[subject];
    const marks = checkpoints.flatMap((checkpoint): Door[] =>
      !marked.includes(subject)
        ? []
        : person[checkpoint] === null
          ? [
              { kind: "mark", subject, checkpoint, word: "aboard" },
              { kind: "mark", subject, checkpoint, word: "ashore" },
            ]
          : [{ kind: "undo", subject, checkpoint }],
    );
    const deskDoors: Door[] =
      desk && isGuest(subject) && person.gone === null
        ? [
            { kind: "turn away", subject },
            { kind: "no-show", subject },
          ]
        : [];
    return [...marks, ...deskDoors];
  });
}

function onTheWater(person: Person): boolean {
  return person.departure === "aboard" || person.after_dive_1 !== null;
}

function stillOut(person: Person): boolean {
  return (
    person.after_dive_1 === "ashore" ||
    (person.departure === "aboard" && person.after_dive_1 !== "aboard")
  );
}

function railRefusal(state: State, door: RailDoor): "not_ready" | null {
  const boardingAtDeparture =
    door.kind === "mark" && door.word === "aboard" && door.checkpoint === "departure";
  const blocked = door.subject === "unsigned guest" || state[door.subject].gone === "turn away";
  return boardingAtDeparture && blocked ? "not_ready" : null;
}

function writesOffADiverNotBack(state: State, door: Door): boolean {
  return door.kind === "no-show" && state[door.subject].after_dive_1 === "ashore";
}

async function take(
  inside: AppDb,
  world: World,
  state: State,
  ids: EventIds,
  door: Door,
): Promise<{ accepted: boolean; state: State; ids: EventIds }> {
  const put = (subject: Subject, person: Person, checkpoint?: Checkpoint, id?: string | null) => ({
    state: { ...state, [subject]: person },
    ids:
      checkpoint === undefined
        ? ids
        : { ...ids, [subject]: { ...ids[subject], [checkpoint]: id ?? null } },
  });
  const person = state[door.subject];
  if (atTheDesk(door)) {
    const bookingId = world.bookingIds[door.subject];
    const outcome =
      door.kind === "turn away"
        ? await turnBookingAway(inside, {
            shopId: world.shopId,
            bookingId,
            reason: "waiver",
            recordedByPersonId: world.recorderId,
          })
        : await markBookingNoShow(inside, {
            shopId: world.shopId,
            bookingId,
            recordedByPersonId: world.recorderId,
          });
    const trail = JSON.stringify({ state, door });
    if (outcome.ok) expect(onTheWater(person), trail).toBe(false);
    if (writesOffADiverNotBack(state, door)) expect(outcome.ok, trail).toBe(false);
    if (!outcome.ok) return { accepted: false, state, ids };
    return { accepted: true, ...put(door.subject, { ...person, gone: door.kind }) };
  }
  const status =
    door.kind === "undo" ? "cleared" : door.word === "aboard" ? "boarded" : "not_boarded";
  const retractsEventId =
    door.kind === "undo" ? (ids[door.subject][door.checkpoint] ?? undefined) : undefined;
  const common = {
    shopId: world.shopId,
    tripId: world.tripId,
    recordedByPersonId: world.recorderId,
    status,
    checkpoint: door.checkpoint,
    retractsEventId,
  } as const;
  const outcome = isGuest(door.subject)
    ? await recordRollCall(inside, { ...common, bookingId: world.bookingIds[door.subject] })
    : await recordCrewRollCall(inside, { ...common, personId: world.crewId });
  expect(outcome.ok ? null : outcome.reason, JSON.stringify({ state, door })).toBe(
    railRefusal(state, door),
  );
  if (!outcome.ok) return { accepted: false, state, ids };
  const word: Word = door.kind === "undo" ? null : door.word;
  return {
    accepted: true,
    ...put(
      door.subject,
      { ...person, [door.checkpoint]: word },
      door.checkpoint,
      door.kind === "undo" ? null : outcome.eventId,
    ),
  };
}

async function expectManifestAgrees(inside: AppDb, world: World, state: State) {
  const trail = JSON.stringify(state);
  const manifests = await getTripManifests(inside, world.shopId, world.tripId);
  const at = (checkpoint: Checkpoint) => {
    const manifest = manifests?.find((entry) => entry.checkpoint === checkpoint);
    if (!manifest) throw new Error(`no manifest at ${checkpoint}`);
    return manifest;
  };
  const departure = at("departure");
  const aboardAtDeparture = SUBJECTS.filter((subject) => state[subject].departure === "aboard");
  expect(manifestPhysicalCounts(departure).boarded, trail).toBe(aboardAtDeparture.length);
  for (const diver of departure.divers) {
    const boarded = rollCallRowState("departure", diver.rollCall).boarded;
    expect(Boolean(diver.turnedAway) && boarded, trail).toBe(false);
  }
  const afterDive = at("after_dive_1");
  const anyoneOut = SUBJECTS.some((subject) => stillOut(state[subject]));
  if (anyoneOut) expect(afterDive.completeness.complete, trail).toBe(false);
  const unaccounted =
    (await listUnaccountedForByTrip(inside, world.shopId, [world.tripId])).get(world.tripId) ??
    new Set<string>();
  for (const guest of GUESTS) {
    if (state[guest].after_dive_1 === "ashore") {
      expect([...unaccounted], trail).toContain(world.bookingIds[guest]);
    }
  }
  return afterDive.completeness.complete;
}

async function openTheBoat(boardedFirst: readonly Subject[]) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() + 48 * 60 * MINUTE);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Model roll-call departure",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE),
    capacity: 4,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: null, requiresWaiver: true, requiresPayment: false })
    .where(eq(tripRequirements.tripId, trip.id));
  const seatOf = async (guest: Guest) => {
    const seated = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: `Model ${guest}`,
      email: `${guest.replace(" ", ".")}@example.com`,
    });
    if (!seated.ok) throw new Error(`model ${guest} not seated`);
    return seated.bookingId;
  };
  const bookingIds = {
    "ready guest": await seatOf("ready guest"),
    "unsigned guest": await seatOf("unsigned guest"),
  };
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId: bookingIds["ready guest"],
  });
  if (!issued.ok) throw new Error("waiver link not issued");
  await completeWaiver(db, issued.key, {
    signerName: "Model ready guest",
    agreed: true,
    medicalAnswers: clearAnswers,
  });
  const departed = new Date(nowMs() - 10 * MINUTE);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * MINUTE) })
    .where(eq(tripsWithDeleted.id, trip.id));
  const crewId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: crewId });
  const world: World = {
    shopId: shop.id,
    tripId: trip.id,
    recorderId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    crewId,
    bookingIds,
  };
  const nobody: Person = { departure: null, after_dive_1: null, gone: null };
  const noIds = { departure: null, after_dive_1: null };
  let start: State = { "ready guest": nobody, "unsigned guest": nobody, crew: nobody };
  let startIds: EventIds = { "ready guest": noIds, "unsigned guest": noIds, crew: noIds };
  if (boardedFirst.length > 0) {
    const events = await seedRollCallEvidence(
      db,
      boardedFirst
        .map((subject) =>
          isGuest(subject)
            ? { bookingId: bookingIds[subject] }
            : { subjectKind: "crew" as const, crewPersonId: crewId },
        )
        .map((subject) => ({
          ...subject,
          shopId: shop.id,
          tripId: trip.id,
          recordedByPersonId: world.recorderId,
          status: "boarded" as const,
          checkpoint: "departure",
          source: "live" as const,
          occurredAt: new Date(nowMs() - 5 * MINUTE),
        })),
    );
    boardedFirst.forEach((subject, index) => {
      start = { ...start, [subject]: { ...nobody, departure: "aboard" } };
      startIds = { ...startIds, [subject]: { ...noIds, departure: events[index]?.id ?? null } };
    });
  }
  return { world, start, startIds };
}

async function walkRollCall(options: {
  checkpoints: readonly Checkpoint[];
  desk: boolean;
  boardedFirst: readonly Subject[];
  marked?: readonly Subject[];
  maxDepth?: number;
}) {
  const { world, start, startIds } = await openTheBoat(options.boardedFirst);
  const everyoneBoardedFirst = options.boardedFirst.length === SUBJECTS.length;
  let reportedAllBack = 0;
  let refusedWriteOffs = 0;
  const walked = await walkEveryState<State, Door, EventIds>({
    db: ctx.db,
    start,
    startReal: startIds,
    maxDepth: options.maxDepth,
    steps: (state) =>
      doorsFrom(state, options.checkpoints, options.desk, options.marked ?? SUBJECTS),
    take: async (inside, { state, real }, door) => {
      const outcome = await take(inside, world, state, real, door);
      if (writesOffADiverNotBack(state, door)) refusedWriteOffs += 1;
      if (outcome.accepted) {
        const allBack = await expectManifestAgrees(inside, world, outcome.state);
        const nobodyOut = SUBJECTS.every((subject) => !stillOut(outcome.state[subject]));
        const trail = JSON.stringify(outcome.state);
        if (everyoneBoardedFirst) expect(allBack, trail).toBe(nobodyOut);
        if (allBack) reportedAllBack += 1;
      }
      return { accepted: outcome.accepted, state: outcome.state, real: outcome.ids };
    },
  });
  return { ...walked, refusedWriteOffs, reportedAllBack };
}

describe("roll call on one boat, checked against a model in every reachable state", () => {
  it("counts heads the model counts and never boards someone the desk sent home", async () => {
    const walked = await walkRollCall({
      checkpoints: ["departure"],
      desk: true,
      boardedFirst: [],
      maxDepth: 3,
    });

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 58,
        "refusedWriteOffs": 0,
        "reportedAllBack": 0,
        "states": 72,
        "steps": 260,
      }
    `);
  }, 60_000);

  it("never reports the boat all back after a dive with anyone still out", async () => {
    const walked = await walkRollCall({
      checkpoints: ["after_dive_1"],
      desk: false,
      boardedFirst: SUBJECTS,
    });

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "refusedWriteOffs": 0,
        "reportedAllBack": 3,
        "states": 27,
        "steps": 108,
      }
    `);
  }, 60_000);

  it("refuses the desk a no-show for a diver the crew recorded not back after a dive", async () => {
    const walked = await walkRollCall({
      checkpoints: ["after_dive_1"],
      desk: true,
      boardedFirst: ["ready guest", "crew"],
      maxDepth: 2,
    });

    expect(walked.refusedWriteOffs).toBeGreaterThan(0);
    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 22,
        "refusedWriteOffs": 2,
        "reportedAllBack": 0,
        "states": 33,
        "steps": 80,
      }
    `);
  }, 60_000);

  it("never reports the boat all back while a guest has no departure mark", async () => {
    const walked = await walkRollCall({
      checkpoints: ["after_dive_1"],
      desk: false,
      boardedFirst: ["ready guest", "crew"],
      marked: ["ready guest", "crew"],
    });

    expect(walked.reportedAllBack).toBe(0);
    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "refusedWriteOffs": 0,
        "reportedAllBack": 0,
        "states": 9,
        "steps": 24,
      }
    `);
  }, 60_000);
});
