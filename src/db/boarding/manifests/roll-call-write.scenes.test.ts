import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  lockReviewConfirmation,
  refuseReviewConfirmation,
} from "@/db/boarding/offline-review-refusals";
import type { AppDb } from "@/db/client";
import {
  activityEvents,
  bookings,
  includingDeleted,
  rollCallEventsBothSubjects,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { appDb } from "@/test/app-db";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { type Kind, NOBODY, rollCallScenes, type Scene, TAP } from "@/test/roll-call-scenes";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const UNDO = "00000000-0000-4000-8000-0000000000a2";

const ctx = fileScopedShopContext();
const { boat, sceneOf, offline, idOf, setTrip, cancelled, block, releaseSeat, witnessed } =
  rollCallScenes(ctx);

class Unwind extends Error {}

/** Run one scene for one kind and unwind it; the answer is the last outcome plus everything it left. */
async function observed(kind: Kind, scene: (at: Scene) => Promise<unknown>) {
  let seen = "";
  await ctx.db
    .transaction(async (tx) => {
      const inside = appDb(tx);
      const outcome = await scene(sceneOf(inside, kind));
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
