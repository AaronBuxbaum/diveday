import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  crewNotices,
  emailBounces,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { changeTripCrew } from "@/db/trips/trips-crew";
import { getTripCrewAssignments, listStaff } from "@/db/trips/trips-crew-reads";
import { CREW_NOTICE_SETTLE_MS } from "@/lib/crew-and-boats/crew-notices";
import type {
  Notification,
  NotificationDelivery,
  NotificationProvider,
} from "@/lib/messages/notifications";
import { DAY_MS, HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import {
  countPendingCrewNotices,
  flushUrgentCrewNotices,
  recordCrewNotices,
  sendDueCrewNotices,
} from "./crew-notices";

const ctx = fileScopedShopContext();
const EMAIL = `crew-${randomUUID()}@diveday.example`;
const SENT: NotificationDelivery = { status: "sent", providerMessageId: "m-1" };
const THROTTLED: NotificationDelivery = { status: "failed", retryable: true, errorCode: "slow" };
const REFUSED: NotificationDelivery = { status: "failed", retryable: false, errorCode: "bounced" };

const who = { owner: "", crew: "" };

beforeEach(async () => {
  const { db, shop } = ctx;
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
  await db.delete(crewNotices).where(eq(crewNotices.shopId, shop.id));
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const crew = staff.find(
    (row) => !row.roles.includes("owner") && !row.roles.includes("manager"),
  )?.person;
  if (!owner || !crew) throw new Error("demo staff missing an owner or a crew member");
  await db.update(peopleWithRemoved).set({ email: EMAIL }).where(eq(peopleWithRemoved.id, crew.id));
  await db.update(userAccounts).set({ email: EMAIL }).where(eq(userAccounts.personId, crew.id));
  Object.assign(who, { owner: owner.id, crew: crew.id });
});

async function departure(days: number) {
  const startsAt = new Date(nowDate().getTime() + (400 + days) * DAY_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: "Dawn Wreck",
    capacity: 10,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
  });
  if (!trip) throw new Error("trip not created");
  return trip;
}

const crewed = (tripId: string, operation: "assign" | "unassign" = "assign") =>
  changeTripCrew(
    ctx.db,
    ctx.shop.id,
    tripId,
    { operation, personId: who.crew },
    { actorPersonId: who.owner },
  );

function answering(...answers: (NotificationDelivery | Error)[]) {
  const asked: Notification[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      asked.push(notification);
      const answer = answers.shift() ?? SENT;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { asked, provider };
}

const settled = () => new Date(nowDate().getTime() + CREW_NOTICE_SETTLE_MS);
const tick = (provider: NotificationProvider, now = settled()) =>
  sendDueCrewNotices(ctx.db, { now, provider, origin: "https://diveday.example" });
const pending = () => countPendingCrewNotices(ctx.db, ctx.shop.id, who.crew);
const outcomes = async (...tripIds: string[]) =>
  (
    await ctx.db
      .select({ outcome: crewNotices.outcome })
      .from(crewNotices)
      .where(and(eq(crewNotices.personId, who.crew), inArray(crewNotices.tripId, tripIds)))
      .orderBy(asc(crewNotices.seq))
  ).map((row) => row.outcome);
const deskToCall = async (tripId: string) =>
  (await getTripCrewAssignments(ctx.db, ctx.shop.id, tripId))
    .filter((entry) => entry.emailFailed)
    .map((entry) => entry.personId);

describe("crew news that did not go", () => {
  it.each([
    ["the provider fails", THROTTLED],
    ["the provider throws", new Error("lost the provider")],
    ["no provider is set up", { status: "not_configured" as const }],
  ])("goes on the next tick, once, when %s", async (_, answer) => {
    const trip = await departure(2);
    await crewed(trip.id);
    const { asked, provider } = answering(answer);
    expect(await tick(provider)).toMatchObject({ sent: 0, failed: 1 });
    expect(await pending()).toBe(1);
    expect(await deskToCall(trip.id)).toEqual([who.crew]);

    expect(await tick(provider)).toMatchObject({ sent: 1, failed: 0 });
    expect(asked).toHaveLength(2);
    expect(await pending()).toBe(0);
    expect(await deskToCall(trip.id)).toEqual([]);
    await tick(provider);
    expect(asked).toHaveLength(2);
  });

  it("goes on the next tick when an urgent change could not be sent at once", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    const { asked, provider } = answering(THROTTLED);
    const input = { shopId: ctx.shop.id, tripIds: [trip.id], provider };
    const now = new Date(trip.startsAt.getTime() - 6 * HOUR_MS);
    expect(await flushUrgentCrewNotices(ctx.db, { ...input, now })).toMatchObject({ failed: 1 });
    expect(await pending()).toBe(1);
    expect(await tick(provider, now)).toMatchObject({ sent: 1 });
    expect(asked).toHaveLength(2);
  });

  it("is told as it stands by then, and not at all once undone", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    const { asked, provider } = answering(THROTTLED);
    await tick(provider);
    await crewed(trip.id, "unassign");
    expect(await tick(provider)).toMatchObject({ quiet: 1, sent: 0 });
    expect(asked).toHaveLength(1);
    expect(await outcomes(trip.id)).toEqual(["netted", "netted"]);
    expect(await pending()).toBe(0);
  });

  it("stops at the departure", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    const { asked, provider } = answering(THROTTLED);
    await tick(provider);
    await tick(provider, trip.startsAt);
    expect(asked).toHaveLength(1);
    expect(await outcomes(trip.id)).toEqual(["skipped"]);
    expect(await pending()).toBe(0);
  });

  it("leaves settled what the message was never going to say", async () => {
    const undone = await departure(2);
    const sailed = await departure(3);
    const ahead = await departure(5);
    for (const trip of [undone, sailed, ahead]) await crewed(trip.id);
    await crewed(undone.id, "unassign");
    await ctx.db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, sailed.id));
    const { provider } = answering(THROTTLED);
    await tick(provider);
    expect(await pending()).toBe(1);
    expect(await outcomes(undone.id, sailed.id, ahead.id)).toEqual([
      "netted",
      "skipped",
      "failed",
      "netted",
    ]);
  });
});

describe("crew news that never will go", () => {
  it("settles after one refusal for good, and still tells the desk to call", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    const { asked, provider } = answering(REFUSED);
    expect(await tick(provider)).toMatchObject({ failed: 1 });
    await tick(provider);
    expect(asked).toHaveLength(1);
    expect(await pending()).toBe(0);
    expect(await deskToCall(trip.id)).toEqual([who.crew]);
  });

  it("settles unsent for an address that bounced for good", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    await ctx.db.insert(emailBounces).values({
      shopId: ctx.shop.id,
      providerMessageId: "earlier",
      event: "bounce",
      bounceType: "Permanent",
      recipient: EMAIL,
      occurredAt: nowDate(),
    });
    const { asked, provider } = answering();
    await tick(provider);
    expect(asked).toEqual([]);
    expect(await pending()).toBe(0);
    expect(await outcomes(trip.id)).toEqual(["failed"]);
  });

  it("settles for somebody with no address, and in a demo shop", async () => {
    const trip = await departure(2);
    await crewed(trip.id);
    await ctx.db.delete(userAccounts).where(eq(userAccounts.personId, who.crew));
    await ctx.db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.id, who.crew));
    const { asked, provider } = answering();
    await tick(provider);
    expect(await outcomes(trip.id)).toEqual(["no_recipient"]);
    expect(await pending()).toBe(0);

    const other = await departure(4);
    await crewed(other.id);
    await ctx.db.update(shops).set({ isDemo: true }).where(eq(shops.id, ctx.shop.id));
    await tick(provider);
    expect(await outcomes(other.id)).toEqual(["demo"]);
    expect(await pending()).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe("a database that fails part way", () => {
  async function oneRow() {
    const { db, shop } = await seededShopContext();
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    await db.delete(crewNotices);
    const [member] = await listStaff(db, shop.id);
    const startsAt = new Date(nowDate().getTime() + 2 * DAY_MS);
    const endsAt = new Date(startsAt.getTime() + HOUR_MS);
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Reef",
      capacity: 4,
      startsAt,
      endsAt,
    });
    if (!member || !trip) throw new Error("expected a staff member and a trip");
    const personId = member.person.id;
    await recordCrewNotices(db, [
      { shopId: shop.id, personId, tripId: trip.id, change: "assigned", actorPersonId: null },
    ]);
    const { asked, provider } = answering();
    return {
      db,
      asked,
      pass: () => sendDueCrewNotices(db, { now: settled(), provider }),
      waiting: () => countPendingCrewNotices(db, shop.id, personId),
    };
  }

  it("tells them on the next tick when the news could not be put together", async () => {
    const { db, asked, pass, waiting } = await oneRow();
    await db.execute(sql`alter table user_accounts rename column status to away`);
    expect(await pass()).toMatchObject({ failed: 1 });
    expect(asked).toEqual([]);
    expect(await waiting()).toBe(1);
    await db.execute(sql`alter table user_accounts rename column away to status`);
    expect(await pass()).toMatchObject({ sent: 1 });
    expect(await waiting()).toBe(0);
  });

  it("never tells them twice when only writing down that it went failed", async () => {
    const { db, asked, pass, waiting } = await oneRow();
    await db.execute(
      sql`alter table crew_notices add constraint outage check (outcome is distinct from 'sent') not valid`,
    );
    expect(await pass()).toMatchObject({ failed: 1 });
    expect(asked).toHaveLength(1);
    expect(await waiting()).toBe(0);
    await db.execute(sql`alter table crew_notices drop constraint outage`);
    await pass();
    expect(asked).toHaveLength(1);
  });
});
