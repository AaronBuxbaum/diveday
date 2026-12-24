import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { buddyTeamEvents } from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import {
  insertBooking,
  insertCard,
  insertEach,
  insertPerson,
  insertRoles,
  insertShop,
  insertTrip,
  insertUserAccount,
} from "@/test/rows";
import { wholeCard } from "@/test/whole-card";
import {
  addBuddyTeamMember,
  dissolveBuddyTeam,
  formBuddyTeam,
  removeBuddyTeamMember,
} from "./buddy-teams";

type Operation = "form" | "add" | "remove" | "dissolve";

async function fixture(operation: Operation) {
  const pg = await postgresTestDb();
  const shop = await insertShop(pg.db, { name: "Trail shop", slug: "trail-shop", timezone: "UTC" });
  const owner = await insertPerson(pg.db, shop.id, { fullName: "Owner", roles: [] });
  const first = await insertPerson(pg.db, shop.id, { fullName: "Maya Stone" });
  const second = await insertPerson(pg.db, shop.id, { fullName: "Second Diver" });
  const third = await insertPerson(pg.db, shop.id, { fullName: "Third Diver" });
  await insertRoles(pg.db, owner.id, "owner");
  await insertUserAccount(pg.db, owner.id, {
    email: "owner@example.com",
    hashedPassword: "unused",
  });
  const trip = await insertTrip(pg.db, shop.id, {
    title: "Reef trip",
    startsAt: new Date("2031-05-12T13:00:00Z"),
    endsAt: new Date("2031-05-12T17:00:00Z"),
    capacity: 6,
  });
  const seats = await insertEach(
    [first, second, third].map((person) => ({
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
      status: "booked" as const,
      bookedAs: "diver" as const,
      participantType: "diver" as const,
    })),
    (row) => insertBooking(pg.db, row),
  );
  const members = seats.map((seat) => ({ kind: "diver" as const, bookingId: seat.id }));
  const card = await insertCard(
    pg.db,
    wholeCard({
      kind: "level",
      shopId: shop.id,
      personId: first.id,
      agency: "padi",
      level: "open_water",
      identifier: "CARD",
      status: "verified",
      reviewedByPersonId: owner.id,
    }),
  );
  if (!card || !members[0] || !members[2]) throw new Error("fixture missing");
  const common = { shopId: shop.id, tripId: trip.id, recordedByPersonId: owner.id };
  const formed =
    operation === "form"
      ? null
      : await formBuddyTeam(pg.connect(), {
          ...common,
          members: operation === "add" ? members.slice(0, 2) : members,
        });
  if (formed && !formed.ok) throw new Error(`initial team refused: ${formed.reason}`);
  const teamId = formed?.ok ? formed.teamId : "";
  const mutate = () =>
    operation === "form"
      ? formBuddyTeam(pg.connect(), { ...common, members: members.slice(0, 2) })
      : operation === "add"
        ? addBuddyTeamMember(pg.connect(), { ...common, teamId, member: members[2] })
        : operation === "remove"
          ? removeBuddyTeamMember(pg.connect(), { ...common, teamId, member: members[0] })
          : dissolveBuddyTeam(pg.connect(), { ...common, teamId });
  const erase = () =>
    anonymizeDiver(pg.connect(), { shopId: shop.id, personId: first.id, actorPersonId: owner.id });
  const noName = async () => {
    const events = await pg.db
      .select({ names: buddyTeamEvents.memberNames })
      .from(buddyTeamEvents)
      .where(eq(buddyTeamEvents.shopId, shop.id));
    expect(JSON.stringify(events)).not.toContain("Maya Stone");
  };
  return { pg, card, mutate, erase, noName };
}

describePostgres("manual buddy team trail against erasure", () => {
  for (const operation of ["form", "add", "remove", "dissolve"] as const) {
    it(`${operation}: erasure waits for the already-resolved event and scrubs its name`, async () => {
      const { pg, mutate, erase, noName } = await fixture(operation);
      await pg.db.execute(
        sql`create function test_hold_buddy_event() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(281033); return new; end $$`,
      );
      await pg.db.execute(
        sql`create trigger test_hold_buddy_event before insert on buddy_team_events for each row execute function test_hold_buddy_event()`,
      );
      const gate = await holdRowLock(pg, sql`select pg_advisory_xact_lock(281033)`);
      const mutation = mutate();
      let erasing: ReturnType<typeof erase> | undefined;
      let erased = false;
      try {
        await waitForLockWaiters(pg.db, 1);
        erasing = erase();
        void erasing.then(() => {
          erased = true;
        });
        try {
          await waitForLockWaiters(pg.db, 2, 1_000);
        } catch (error) {
          if (!erased) throw error;
        }
      } finally {
        await gate.release();
      }
      expect((await mutation).ok).toBe(true);
      expect((await erasing)?.ok).toBe(true);
      await noName();
    });

    it(`${operation}: a writer backs out while erasure owns a member`, async () => {
      const { pg, card, mutate, erase, noName } = await fixture(operation);
      const gate = await holdRowLock(
        pg,
        sql`select id from cards where id = ${card.id} for update`,
      );
      const erasing = erase();
      try {
        await waitForLockWaiters(pg.db, 1);
        expect(await mutate()).toEqual({ ok: false, reason: "busy" });
      } finally {
        await gate.release();
      }
      expect((await erasing).ok).toBe(true);
      await noName();
    });
  }
});
