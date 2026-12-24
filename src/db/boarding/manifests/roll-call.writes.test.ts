import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  lockReviewConfirmation,
  refuseReviewConfirmation,
} from "@/db/boarding/offline-review-refusals";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  activityEvents,
  bookings,
  includingDeleted,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { nowDate, nowMs } from "@/lib/time/clock";
import { appDb } from "@/test/app-db";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import "@/test/harness";
import { recordCrewRollCall, recordRollCall } from ".";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const ctx = fileScopedShopContext();
const MINUTE = 60_000;
const NOBODY = "00000000-0000-4000-8000-000000000001";
const TAP = "00000000-0000-4000-8000-0000000000a1";
const UNDO = "00000000-0000-4000-8000-0000000000a2";

type Shared = Omit<Parameters<typeof recordCrewRollCall>[1], "personId">;
type Kind = "diver" | "crew";
type Send = (
  over?: Partial<Shared>,
  as?: { kind?: Kind; id?: string },
) => ReturnType<typeof recordCrewRollCall | typeof recordRollCall>;
type Boat = { shopId: string; tripId: string; ownerId: string; crewId: string; bookingId: string };
type Scene = { inside: AppDb; boat: Boat; send: Send; kind: Kind };

let boat: Boat;
beforeEach(async () => {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() + 48 * 60 * MINUTE);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Write-by-write departure",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE),
    capacity: 4,
  });
  if (!trip) throw new Error("departure not created");
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: null, requiresWaiver: false, requiresPayment: false })
    .where(eq(tripRequirements.tripId, trip.id));
  const seated = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Write Diver",
    email: "write.diver@example.com",
  });
  if (!seated.ok) throw new Error("diver not seated");
  const crewId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await db.insert(tripAssignments).values({ shopId: shop.id, tripId: trip.id, personId: crewId });
  const departed = new Date(nowMs() - 10 * MINUTE);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * MINUTE) })
    .where(eq(tripsWithDeleted.id, trip.id));
  boat = {
    shopId: shop.id,
    tripId: trip.id,
    ownerId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    crewId,
    bookingId: seated.bookingId,
  };
});

class Unwind extends Error {}

/** Run one scene for one kind and unwind it; the answer is the last outcome plus everything it left. */
async function observed(kind: Kind, scene: (at: Scene) => Promise<unknown>) {
  let seen = "";
  await ctx.db
    .transaction(async (tx) => {
      const inside = appDb(tx);
      const send: Send = (over = {}, as = {}) => {
        const input: Shared = {
          shopId: boat.shopId,
          tripId: boat.tripId,
          recordedByPersonId: boat.ownerId,
          status: "boarded",
          ...over,
        };
        return (as.kind ?? kind) === "diver"
          ? recordRollCall(inside, { ...input, bookingId: as.id ?? boat.bookingId })
          : recordCrewRollCall(inside, { ...input, personId: as.id ?? boat.crewId });
      };
      const outcome = await scene({ inside, boat, send, kind });
      seen = await whatStands(inside, outcome);
      throw new Unwind();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Unwind)) throw error;
    });
  return seen;
}

async function whatStands(inside: AppDb, outcome: unknown) {
  const rows = await inside
    .select()
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.tripId, boat.tripId))
    .orderBy(rollCallEventsBothSubjects.seq);
  const [seat] = await inside
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, boat.bookingId));
  const [trip] = await inside
    .select({ paused: tripsWithDeleted.recapAutoSendPaused })
    .from(includingDeleted(tripsWithDeleted))
    .where(eq(tripsWithDeleted.id, boat.tripId));
  const trail = await inside
    .select({ code: activityEvents.code })
    .from(activityEvents)
    .where(
      and(eq(activityEvents.tripId, boat.tripId), eq(activityEvents.actorPersonId, boat.ownerId)),
    );
  const names = new Map<string, string>([
    [boat.bookingId, "SEAT"],
    [boat.crewId, "CAPTAIN"],
    [boat.ownerId, "OWNER"],
    ...rows.map((row, index): [string, string] => [row.id, `#${index + 1}`]),
  ]);
  const plain = (value: unknown) =>
    [...names].reduce((text, [id, name]) => text.replaceAll(id, name), JSON.stringify(value));
  const marks = rows.map((row) =>
    plain({
      who: row.bookingId ?? row.crewPersonId,
      by: row.recordedByPersonId,
      at: row.checkpoint,
      said: row.statementStatus,
      stands: row.status,
      source: row.source,
      day: row.meetingDay,
      ...(row.note ? { note: row.note } : {}),
      ...(row.retractsEventId ? { retracts: row.retractsEventId } : {}),
      ...(row.observedEvidenceIds ? { observed: row.observedEvidenceIds } : {}),
      ...(row.readinessStatus ? { readiness: row.readinessStatus } : {}),
      ...(row.captureContext?.liveRecountVerified ? { recount: true } : {}),
      has: [
        row.offlineMeetingGeneration === null ? "" : "meeting generation",
        row.offlineAssignmentGeneration === null ? "" : "seat generation",
        row.offlineCrewAssignmentId === null ? "" : "crew assignment",
        row.offlineSnapshotSavedAt === null ? "" : "snapshot time",
        row.captureContext?.offlineSnapshotId ? "snapshot id" : "",
        row.certificationSnapshot === null ? "" : "diver cards",
        row.credentialSnapshot === null ? "" : "crew credentials",
      ].filter(Boolean),
    }),
  );
  const extras = [
    seat?.status === "booked" ? "" : `seat ${seat?.status}`,
    trip?.paused ? "recap paused" : "",
    ...trail.map((line) => line.code).filter((code) => code.startsWith("booking_no_show")),
  ].filter(Boolean);
  return [plain(outcome), ...marks, ...extras].join("\n");
}

const offline = {
  source: "offline",
  clientEventId: TAP,
  offlineSnapshotSavedAt: nowDate(),
  occurredAt: new Date(nowMs() - 5 * MINUTE),
} as const;

const setTrip = (inside: AppDb, values: Partial<typeof tripsWithDeleted.$inferInsert>) =>
  inside.update(tripsWithDeleted).set(values).where(eq(tripsWithDeleted.id, boat.tripId));
const cancelled = (minutesAgo: number) => ({
  status: "cancelled" as const,
  cancelledAt: new Date(nowMs() - minutesAgo * MINUTE),
});
const idOf = (outcome: Awaited<ReturnType<Send>>) => {
  if (!outcome.ok) throw new Error(`fixture mark refused: ${outcome.reason}`);
  return outcome.eventId;
};
const block = (inside: AppDb) =>
  inside
    .update(tripRequirements)
    .set({ requiresWaiver: true })
    .where(eq(tripRequirements.tripId, boat.tripId));

/** The desk released a seat this scene's subject holds. */
const releaseSeat = ({ inside, kind }: Scene) =>
  inside
    .update(bookings)
    .set({ status: "no_show", ...(kind === "crew" ? { personId: boat.crewId } : {}) })
    .where(eq(bookings.id, boat.bookingId));

const LIVE: Record<string, (at: Scene) => Promise<unknown>> = {
  "boarded at departure": ({ send }) => send(),
  "not boarded at departure": ({ send }) => send({ status: "not_boarded" }),
  "boarded after a dive": ({ send }) => send({ checkpoint: "after_dive_1" }),
  "not back after a dive, with a note": ({ send }) =>
    send({ status: "not_boarded", checkpoint: "after_dive_1", note: "  Last seen at the line " }),
  "a note at departure": ({ send }) => send({ status: "not_boarded", note: "Late" }),
  "a note on a boarding that answers a missing mark": async ({ send }) => {
    await send({ status: "not_boarded", checkpoint: "after_dive_1" });
    return send({ checkpoint: "after_dive_1", note: "Surfaced at the stern" });
  },
  "blocked by a waiver, at departure": async ({ inside, send }) => {
    await block(inside);
    return send();
  },
  "blocked by a waiver, after a dive": async ({ inside, send }) => {
    await block(inside);
    return send({ checkpoint: "after_dive_1" });
  },
  "undo naming the standing mark": async ({ send }) =>
    send({ status: "cleared", retractsEventId: idOf(await send()) }),
  "undo naming a replaced mark": async ({ send }) => {
    const first = idOf(await send());
    await send({ status: "not_boarded", observedEvidenceIds: [first] });
    return send({ status: "cleared", retractsEventId: first });
  },
  "undo naming nothing, at departure": ({ send }) => send({ status: "cleared" }),
  "undo naming nothing, after a dive": ({ send }) =>
    send({ status: "cleared", checkpoint: "after_dive_1" }),
  "undo naming the other kind's mark": async ({ send, kind }) => {
    const other = await send({}, { kind: kind === "diver" ? "crew" : "diver" });
    return send({ status: "cleared", retractsEventId: idOf(other) });
  },
  "a checkpoint past the planned dives": ({ send }) => send({ checkpoint: "after_dive_9" }),
  "a meeting day the trip does not have": ({ send }) => send({ meetingDay: 7 }),
  "a negative meeting day": ({ send }) => send({ meetingDay: -1 }),
  "an unknown recorder": ({ send }) => send({ recordedByPersonId: NOBODY }),
  "an unknown subject": ({ send }) => send({}, { id: NOBODY }),
  "an unknown subject at a bad checkpoint": ({ send }) =>
    send({ checkpoint: "after_dive_9" }, { id: NOBODY }),
  "an unknown trip": ({ send }) => send({ tripId: NOBODY }),
  "another shop": ({ send }) => send({ shopId: NOBODY }),
  "a deleted trip": async ({ inside, send }) => {
    await setTrip(inside, { deletedAt: nowDate() });
    return send();
  },
  "a cancelled trip nobody counted": async ({ inside, send }) => {
    await setTrip(inside, cancelled(3));
    return send();
  },
  "a cancelled trip already counting": async ({ inside, send }) => {
    await send();
    await setTrip(inside, cancelled(3));
    return send({ checkpoint: "after_dive_1" });
  },
  "boarding a seat the desk released": async (at) => {
    await releaseSeat(at);
    return at.send();
  },
  "missing after a dive on a released seat": async (at) => {
    await releaseSeat(at);
    return at.send({ status: "not_boarded", checkpoint: "after_dive_1" });
  },
  "not boarded at departure on a released seat": async (at) => {
    await releaseSeat(at);
    return at.send({ status: "not_boarded" });
  },
};

const OFFLINE: Record<string, (at: Scene) => Promise<unknown>> = {
  applied: ({ send }) => send(offline),
  "sent twice": async ({ send }) => {
    await send(offline);
    return send(offline);
  },
  "sent twice, the trip cancelled and deleted between": async ({ inside, send }) => {
    await send(offline);
    await setTrip(inside, { ...cancelled(1), deletedAt: nowDate() });
    return send(offline);
  },
  "the same id with another status": async ({ send }) => {
    await send(offline);
    return send({ ...offline, status: "not_boarded" });
  },
  "an id the other kind holds": async ({ send, kind }) => {
    await send(offline, { kind: kind === "diver" ? "crew" : "diver" });
    return send(offline);
  },
  "an undo sent twice": async ({ send }) => {
    await send(offline);
    const undo = {
      ...offline,
      status: "cleared",
      clientEventId: UNDO,
      retractsClientEventId: TAP,
    } as const;
    await send(undo);
    return send(undo);
  },
  "an id a review confirmation was refused under": async ({ inside, send }) => {
    await lockReviewConfirmation(inside, boat.shopId, TAP);
    await refuseReviewConfirmation(inside, boat.shopId, TAP);
    return send(offline);
  },
  "no client id": ({ send }) => send({ ...offline, clientEventId: undefined }),
  "no snapshot time": ({ send }) => send({ ...offline, offlineSnapshotSavedAt: undefined }),
  "a note with no erasure token": ({ send }) =>
    send({ ...offline, status: "not_boarded", checkpoint: "after_dive_1", note: "At the line" }),
  "a refused note with no erasure token": ({ send }) =>
    send({ ...offline, status: "not_boarded", checkpoint: "after_dive_9", note: "At the line" }),
  "tapped before the cancel": async ({ inside, send }) => {
    await setTrip(inside, cancelled(3));
    return send(offline);
  },
  "tapped after the cancel": async ({ inside, send }) => {
    await setTrip(inside, cancelled(8));
    return send(offline);
  },
  "a witness while witnesses are off": ({ send }) => send({ ...offline, rollCallWitness: "x" }),
};

/** A tap made on a real saved copy of this departure. */
async function witnessed({ inside, kind }: Scene) {
  const [saved] = (await buildOfflineManifestCopies(inside, ctx.shop, boat.ownerId, [boat.tripId]))
    .payloads;
  if (!saved?.snapshotId) throw new Error("no saved copy");
  const key = kind === "diver" ? `seat:${boat.bookingId}` : `crew:${boat.crewId}`;
  const rollCallWitness = saved.rollCallWitnesses?.[`${key}:departure`];
  if (!rollCallWitness) throw new Error("no witness");
  return {
    ...offline,
    meetingDay: saved.rollCallMeetingDay ?? 0,
    offlineSnapshotId: saved.snapshotId,
    offlineErasureEpochToken: saved.erasureEpochToken,
    observedEvidenceIds: [],
    rollCallWitness,
  };
}
const moveMeeting = async (inside: AppDb) => {
  await setTrip(inside, { offlineMeetingGeneration: 99 });
};

const WITNESSED: Record<string, (at: Scene) => Promise<unknown>> = {
  "live, nothing to recount": ({ send }) => send(),
  "live, with a proof that does not verify": ({ send }) =>
    send({ liveRecountProof: { snapshotId: NOBODY, witness: "x", meetingDay: 0 } }),
  applied: async (at) => at.send(await witnessed(at)),
  "sent twice": async (at) => {
    const tap = await witnessed(at);
    await at.send(tap);
    return at.send(tap);
  },
  "sent twice, the meeting changed between": async (at) => {
    const tap = await witnessed(at);
    await at.send(tap);
    await moveMeeting(at.inside);
    return at.send(tap);
  },
  "sent twice, the second without its witness": async (at) => {
    const tap = await witnessed(at);
    await at.send(tap);
    return at.send({ ...tap, rollCallWitness: undefined });
  },
  "sent twice, the trip deleted between": async (at) => {
    const tap = await witnessed(at);
    await at.send(tap);
    await setTrip(at.inside, { deletedAt: nowDate() });
    return at.send(tap);
  },
  "the meeting changed before the sync": async (at) => {
    const tap = await witnessed(at);
    await moveMeeting(at.inside);
    return at.send(tap);
  },
  "a mark landed after the copy was saved": async (at) => {
    const tap = await witnessed(at);
    await at.send({ status: "not_boarded" });
    return at.send(tap);
  },
  "no witness": async (at) => at.send({ ...(await witnessed(at)), rollCallWitness: undefined }),
  "no witness at a bad checkpoint": async (at) =>
    at.send({ ...(await witnessed(at)), rollCallWitness: undefined, checkpoint: "after_dive_9" }),
  "a witness for the other checkpoint": async (at) =>
    at.send({ ...(await witnessed(at)), checkpoint: "after_dive_1" }),
  "a replay of a mark stored before witnesses": async (at) => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    await at.send(offline);
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    return at.send(offline);
  },
  "a replay of a mark stored before witnesses, the trip deleted": async (at) => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    await at.send(offline);
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    await setTrip(at.inside, { deletedAt: nowDate() });
    return at.send(offline);
  },
};

async function bothKinds(scenes: Record<string, (at: Scene) => Promise<unknown>>) {
  const answers: string[] = [];
  for (const [name, scene] of Object.entries(scenes)) {
    for (const kind of ["diver", "crew"] as const)
      answers.push(`== ${name}: ${kind}\n${await observed(kind, scene)}`);
  }
  return `\n${answers.join("\n")}\n`;
}

describe("what each roll call write does, for a diver and for crew", () => {
  it("live", async () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    expect(await bothKinds(LIVE)).toMatchInlineSnapshot(`
      "
      == boarded at departure: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      == boarded at departure: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      == not boarded at departure: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      == not boarded at departure: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == boarded after a dive: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation"]}
      == boarded after a dive: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == not back after a dive, with a note: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"note":"Last seen at the line","has":["meeting generation","seat generation"]}
      recap paused
      == not back after a dive, with a note: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"note":"Last seen at the line","has":["meeting generation","crew assignment"]}
      recap paused
      == a note at departure: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      == a note at departure: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == a note on a boarding that answers a missing mark: diver
      {"ok":true,"eventId":"#2"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"not_boarded","source":"live","day":0,"note":"Surfaced at the stern","readiness":"ready","has":["meeting generation","seat generation"]}
      recap paused
      == a note on a boarding that answers a missing mark: crew
      {"ok":true,"eventId":"#2"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"not_boarded","source":"live","day":0,"note":"Surfaced at the stern","has":["meeting generation","crew assignment"]}
      recap paused
      == blocked by a waiver, at departure: diver
      {"ok":false,"reason":"not_ready"}
      == blocked by a waiver, at departure: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      == blocked by a waiver, after a dive: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"blocked","has":["meeting generation","seat generation"]}
      == blocked by a waiver, after a dive: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == undo naming the standing mark: diver
      {"ok":true,"eventId":"#2"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"live","day":0,"retracts":"#1","has":["meeting generation","seat generation"]}
      == undo naming the standing mark: crew
      {"ok":true,"eventId":"#2"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"live","day":0,"retracts":"#1","has":["meeting generation","crew assignment"]}
      == undo naming a replaced mark: diver
      {"ok":true,"eventId":"#3"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"not_boarded","stands":"boarded","source":"live","day":0,"observed":["#1"],"has":["meeting generation","seat generation"]}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"cleared","stands":"not_boarded","source":"live","day":0,"retracts":"#1","has":["meeting generation","seat generation"]}
      == undo naming a replaced mark: crew
      {"ok":true,"eventId":"#3"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"not_boarded","stands":"boarded","source":"live","day":0,"observed":["#1"],"has":["meeting generation","crew assignment"]}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"cleared","stands":"not_boarded","source":"live","day":0,"retracts":"#1","has":["meeting generation","crew assignment"]}
      == undo naming nothing, at departure: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"live","day":0,"has":["meeting generation","seat generation"]}
      == undo naming nothing, at departure: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == undo naming nothing, after a dive: diver
      {"ok":false,"reason":"retraction_superseded"}
      == undo naming nothing, after a dive: crew
      {"ok":false,"reason":"retraction_superseded"}
      == undo naming the other kind's mark: diver
      {"ok":false,"reason":"retraction_superseded"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      == undo naming the other kind's mark: crew
      {"ok":false,"reason":"retraction_superseded"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      == a checkpoint past the planned dives: diver
      {"ok":false,"reason":"invalid_checkpoint"}
      == a checkpoint past the planned dives: crew
      {"ok":false,"reason":"invalid_checkpoint"}
      == a meeting day the trip does not have: diver
      {"ok":false,"reason":"invalid_checkpoint"}
      == a meeting day the trip does not have: crew
      {"ok":false,"reason":"invalid_checkpoint"}
      == a negative meeting day: diver
      {"ok":false,"reason":"invalid_checkpoint"}
      == a negative meeting day: crew
      {"ok":false,"reason":"invalid_checkpoint"}
      == an unknown recorder: diver
      {"ok":false,"reason":"staff_not_found"}
      == an unknown recorder: crew
      {"ok":false,"reason":"staff_not_found"}
      == an unknown subject: diver
      {"ok":false,"reason":"booking_unavailable"}
      == an unknown subject: crew
      {"ok":false,"reason":"crew_not_assigned"}
      == an unknown subject at a bad checkpoint: diver
      {"ok":false,"reason":"booking_unavailable"}
      == an unknown subject at a bad checkpoint: crew
      {"ok":false,"reason":"invalid_checkpoint"}
      == an unknown trip: diver
      {"ok":false,"reason":"booking_unavailable"}
      == an unknown trip: crew
      {"ok":false,"reason":"trip_unavailable"}
      == another shop: diver
      {"ok":false,"reason":"staff_not_found"}
      == another shop: crew
      {"ok":false,"reason":"staff_not_found"}
      == a deleted trip: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      == a deleted trip: crew
      {"ok":false,"reason":"trip_unavailable"}
      == a cancelled trip nobody counted: diver
      {"ok":false,"reason":"booking_unavailable"}
      == a cancelled trip nobody counted: crew
      {"ok":false,"reason":"trip_unavailable"}
      == a cancelled trip already counting: diver
      {"ok":true,"eventId":"#2"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation"]}
      == a cancelled trip already counting: crew
      {"ok":true,"eventId":"#2"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == boarding a seat the desk released: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      booking_no_show_boarded
      == boarding a seat the desk released: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      booking_no_show_boarded
      == missing after a dive on a released seat: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      recap paused
      booking_no_show_missing_after_dive
      == missing after a dive on a released seat: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      recap paused
      booking_no_show_missing_after_dive
      == not boarded at departure on a released seat: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      seat no_show
      == not boarded at departure on a released seat: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      seat no_show
      "
    `);
  }, 60_000);

  it("offline, without witnesses", async () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    expect(await bothKinds(OFFLINE)).toMatchInlineSnapshot(`
      "
      == applied: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == applied: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == sent twice: diver
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == sent twice: crew
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == sent twice, the trip cancelled and deleted between: diver
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == sent twice, the trip cancelled and deleted between: crew
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == the same id with another status: diver
      {"ok":false,"reason":"client_event_conflict"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == the same id with another status: crew
      {"ok":false,"reason":"client_event_conflict"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == an id the other kind holds: diver
      {"ok":false,"reason":"client_event_conflict"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == an id the other kind holds: crew
      {"ok":false,"reason":"client_event_conflict"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == an undo sent twice: diver
      {"ok":true,"eventId":"#2","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"offline","day":0,"retracts":"#1","has":["snapshot time"]}
      == an undo sent twice: crew
      {"ok":true,"eventId":"#2","duplicate":true}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"cleared","stands":"cleared","source":"offline","day":0,"retracts":"#1","has":[]}
      == an id a review confirmation was refused under: diver
      {"ok":false,"reason":"client_event_conflict"}
      == an id a review confirmation was refused under: crew
      {"ok":false,"reason":"client_event_conflict"}
      == no client id: diver
      {"ok":false,"reason":"snapshot_invalid"}
      == no client id: crew
      {"ok":false,"reason":"snapshot_invalid"}
      == no snapshot time: diver
      {"ok":false,"reason":"snapshot_invalid"}
      == no snapshot time: crew
      {"ok":false,"reason":"snapshot_invalid"}
      == a note with no erasure token: diver
      {"ok":true,"eventId":"#1","noteDisposition":"discarded_unverified_snapshot"}
      {"who":"SEAT","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"offline","day":0,"has":["snapshot time"]}
      recap paused
      == a note with no erasure token: crew
      {"ok":true,"eventId":"#1","noteDisposition":"discarded_unverified_snapshot"}
      {"who":"CAPTAIN","by":"OWNER","at":"after_dive_1","said":"not_boarded","stands":"not_boarded","source":"offline","day":0,"has":[]}
      recap paused
      == a refused note with no erasure token: diver
      {"ok":false,"reason":"invalid_checkpoint","noteDisposition":"discarded_unverified_snapshot"}
      == a refused note with no erasure token: crew
      {"ok":false,"reason":"invalid_checkpoint","noteDisposition":"discarded_unverified_snapshot"}
      == tapped before the cancel: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == tapped before the cancel: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == tapped after the cancel: diver
      {"ok":false,"reason":"booking_unavailable"}
      == tapped after the cancel: crew
      {"ok":false,"reason":"trip_unavailable"}
      == a witness while witnesses are off: diver
      {"ok":false,"reason":"review_required"}
      == a witness while witnesses are off: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      "
    `);
  }, 60_000);

  it("with witnesses", async () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    expect(await bothKinds(WITNESSED)).toMatchInlineSnapshot(`
      "
      == live, nothing to recount: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"readiness":"ready","has":["meeting generation","seat generation","diver cards"]}
      == live, nothing to recount: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"live","day":0,"has":["meeting generation","crew assignment","crew credentials"]}
      == live, with a proof that does not verify: diver
      {"ok":false,"reason":"review_required"}
      == live, with a proof that does not verify: crew
      {"ok":false,"reason":"review_required"}
      == applied: diver
      {"ok":true,"eventId":"#1"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"readiness":"ready","has":["meeting generation","seat generation","snapshot time","snapshot id"]}
      == applied: crew
      {"ok":true,"eventId":"#1"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"has":["meeting generation","crew assignment","snapshot id"]}
      == sent twice: diver
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"readiness":"ready","has":["meeting generation","seat generation","snapshot time","snapshot id"]}
      == sent twice: crew
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"has":["meeting generation","crew assignment","snapshot id"]}
      == sent twice, the meeting changed between: diver
      {"ok":false,"reason":"review_required"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"readiness":"ready","has":["meeting generation","seat generation","snapshot time","snapshot id"]}
      == sent twice, the meeting changed between: crew
      {"ok":false,"reason":"review_required"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"has":["meeting generation","crew assignment","snapshot id"]}
      == sent twice, the second without its witness: diver
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"readiness":"ready","has":["meeting generation","seat generation","snapshot time","snapshot id"]}
      == sent twice, the second without its witness: crew
      {"ok":false,"reason":"review_required"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"has":["meeting generation","crew assignment","snapshot id"]}
      == sent twice, the trip deleted between: diver
      {"ok":true,"eventId":"#1","duplicate":true}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"readiness":"ready","has":["meeting generation","seat generation","snapshot time","snapshot id"]}
      == sent twice, the trip deleted between: crew
      {"ok":false,"reason":"trip_unavailable"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"observed":[],"has":["meeting generation","crew assignment","snapshot id"]}
      == the meeting changed before the sync: diver
      {"ok":false,"reason":"review_required"}
      == the meeting changed before the sync: crew
      {"ok":false,"reason":"review_required"}
      == a mark landed after the copy was saved: diver
      {"ok":false,"reason":"review_required"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","seat generation"]}
      == a mark landed after the copy was saved: crew
      {"ok":false,"reason":"review_required"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"not_boarded","stands":"not_boarded","source":"live","day":0,"has":["meeting generation","crew assignment"]}
      == no witness: diver
      {"ok":false,"reason":"review_required"}
      == no witness: crew
      {"ok":false,"reason":"review_required"}
      == no witness at a bad checkpoint: diver
      {"ok":false,"reason":"review_required"}
      == no witness at a bad checkpoint: crew
      {"ok":false,"reason":"invalid_checkpoint"}
      == a witness for the other checkpoint: diver
      {"ok":false,"reason":"review_required"}
      == a witness for the other checkpoint: crew
      {"ok":false,"reason":"review_required"}
      == a replay of a mark stored before witnesses: diver
      {"ok":false,"reason":"review_required"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == a replay of a mark stored before witnesses: crew
      {"ok":false,"reason":"review_required"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      == a replay of a mark stored before witnesses, the trip deleted: diver
      {"ok":false,"reason":"review_required"}
      {"who":"SEAT","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"readiness":"ready","has":["snapshot time"]}
      == a replay of a mark stored before witnesses, the trip deleted: crew
      {"ok":false,"reason":"trip_unavailable"}
      {"who":"CAPTAIN","by":"OWNER","at":"departure","said":"boarded","stands":"boarded","source":"offline","day":0,"has":[]}
      "
    `);
  }, 60_000);

  afterAll(() => vi.unstubAllEnvs());
});
