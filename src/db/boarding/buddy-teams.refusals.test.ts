import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { asInteger } from "@/db/platform/sql-values";
import { bookings, buddyTeamEvents, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";
import {
  assignCrew,
  buddyStateOf,
  loadBuddyContext,
} from "@/test/substrate-fixtures/db/buddy-teams-test-fixtures";
import {
  addBuddyTeamMember,
  dissolveBuddyTeam,
  formBuddyTeam,
  redactBuddyTeamNames,
  removeBuddyTeamMember,
  sortMembers,
} from "./buddy-teams";
import { diver } from "./buddy-teams.test-support";

const ctx = fileScopedShopContext();
const crew = (personId: string) => ({ kind: "crew" as const, personId });

async function scene() {
  const { db, shop, trip, a, b, c, staff } = await loadBuddyContext(ctx);
  const at = { shopId: shop.id, tripId: trip.id, recordedByPersonId: staff.id };
  const pair = [diver(a.booking.id), diver(b.booking.id)];
  const formed = async () => {
    const outcome = await formBuddyTeam(db, { ...at, members: pair });
    if (!outcome.ok) throw new Error("setup: expected a team");
    return outcome.teamId;
  };
  return { db, at, pair, a, b, c, staff, formed, state: () => buddyStateOf(db, shop.id, trip.id) };
}

async function refuseWrites(times: number, code: string) {
  await ctx.db.execute(sql`create temp sequence team_tries`);
  await ctx.db.execute(
    sql.raw(`create function pg_temp.refuse_team() returns trigger language plpgsql as $$
      begin
        if nextval('pg_temp.team_tries') <= ${times} then
          raise exception 'refused' using errcode = '${code}';
        end if;
        return new;
      end $$`),
  );
  await ctx.db.execute(
    sql`create trigger refuse_team before insert on buddy_team_members for each statement execute function pg_temp.refuse_team()`,
  );
}

async function tries() {
  const [row] = await ctx.db
    .select({ n: sql`nextval('pg_temp.team_tries') - 1`.mapWith(asInteger) })
    .from(sql`(select 1) as one`);
  return row?.n;
}

describe("a team whose people somebody else is writing", () => {
  it("forms on the third try", async () => {
    const { db, at, pair, state } = await scene();
    await refuseWrites(2, "55P03");
    expect(await formBuddyTeam(db, { ...at, members: pair })).toMatchObject({ ok: true });
    expect(await tries()).toBe(3);
    const { teams, trail } = await state();
    expect(teams).toHaveLength(1);
    expect(trail).toHaveLength(1);
  });

  it("says busy after three tries, and leaves nothing behind", async () => {
    const { db, at, pair, state } = await scene();
    await refuseWrites(9, "55P03");
    expect(await formBuddyTeam(db, { ...at, members: pair })).toEqual({
      ok: false,
      reason: "busy",
    });
    expect(await tries()).toBe(3);
    expect(await state()).toEqual({ teams: [], trail: [] });
  });

  it("does not try again, or say busy, over any other failure", async () => {
    const { db, at, pair } = await scene();
    await refuseWrites(9, "P0001");
    await expect(formBuddyTeam(db, { ...at, members: pair })).rejects.toThrow();
    expect(await tries()).toBe(1);
  });
});

describe("who may not be put in a team", () => {
  it.each(["rider", "snorkeler"] as const)("refuses a %s, who has no buddy", async (type) => {
    const { db, at, pair, b, state } = await scene();
    await db.update(bookings).set({ participantType: type }).where(eq(bookings.id, b.booking.id));
    expect(await formBuddyTeam(db, { ...at, members: pair })).toEqual({
      ok: false,
      reason: "not_a_diver",
    });
    expect(await state()).toEqual({ teams: [], trail: [] });
  });

  it("names the crew member when only their id is malformed, and the seat when that is", async () => {
    const { db, at, a } = await scene();
    const form = (members: Parameters<typeof formBuddyTeam>[1]["members"]) =>
      formBuddyTeam(db, { ...at, members });
    expect(await form([diver(a.booking.id), crew("nobody")])).toEqual({
      ok: false,
      reason: "crew_unavailable",
    });
    expect(await form([diver("nobody"), crew("nobody")])).toEqual({
      ok: false,
      reason: "booking_unavailable",
    });
  });
});

describe("changing a team that stands", () => {
  it("refuses a member it already has, a seat in another team, and a team that is not there", async () => {
    const { db, at, a, b, c, staff, formed, state } = await scene();
    await assignCrew(db, { ...at, personId: staff.id });
    const teamId = await formed();
    const other = await formBuddyTeam(db, {
      ...at,
      members: [diver(c.booking.id), crew(staff.id)],
    });
    expect(other).toMatchObject({ ok: true });
    const before = await state();
    const add = (member: ReturnType<typeof diver>, id = teamId) =>
      addBuddyTeamMember(db, { ...at, teamId: id, member });
    expect(await add(diver(a.booking.id.toUpperCase()))).toEqual({
      ok: false,
      reason: "duplicate_member",
    });
    expect(await add(diver(c.booking.id))).toEqual({ ok: false, reason: "already_teamed" });
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, c.booking.id));
    expect(await add(diver(c.booking.id))).toEqual({ ok: false, reason: "booking_unavailable" });
    await db.update(bookings).set({ status: "booked" }).where(eq(bookings.id, c.booking.id));
    const missing = crypto.randomUUID();
    const gone = { ok: false, reason: "team_not_found" };
    expect(await add(diver(c.booking.id), missing)).toEqual(gone);
    const removal = { ...at, teamId: missing, member: diver(b.booking.id) };
    expect(await removeBuddyTeamMember(db, removal)).toEqual(gone);
    expect(await dissolveBuddyTeam(db, { ...at, teamId: missing })).toEqual(gone);
    expect(await removeBuddyTeamMember(db, { ...removal, teamId })).toEqual({
      ok: false,
      reason: "too_few_members",
    });
    expect(
      await removeBuddyTeamMember(db, { ...removal, teamId, member: diver(c.booking.id) }),
    ).toEqual({ ok: false, reason: "not_a_member" });
    expect(await state()).toEqual(before);
  });

  it("adds a crew member who leads another team, and takes only them back out", async () => {
    const { db, at, a, b, c, staff, formed, state } = await scene();
    await assignCrew(db, { ...at, personId: staff.id });
    const teamId = await formed();
    await formBuddyTeam(db, { ...at, members: [diver(c.booking.id), crew(staff.id)] });
    const change = { ...at, teamId, member: crew(staff.id) };
    const sizes = async () =>
      (await state()).teams.map((team) => team.members.length).sort((x, y) => x - y);
    expect(await addBuddyTeamMember(db, change)).toEqual({ ok: true });
    expect(await sizes()).toEqual([2, 3]);
    expect(await removeBuddyTeamMember(db, change)).toEqual({ ok: true });
    expect(await sizes()).toEqual([2, 2]);
    const { teams } = await state();
    const ids = teams.flatMap((team) =>
      team.members.flatMap((member) => (member.kind === "diver" ? [member.bookingId] : [])),
    );
    expect(ids.sort()).toEqual([a.booking.id, b.booking.id, c.booking.id].sort());
  });

  it("can be taken apart, but not added to, once the trip is called off", async () => {
    const { db, at, b, c, formed, state } = await scene();
    const teamId = await formed();
    const third = { ...at, teamId, member: diver(c.booking.id) };
    expect(await addBuddyTeamMember(db, third)).toEqual({ ok: true });
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, at.tripId));
    expect(await removeBuddyTeamMember(db, third)).toEqual({ ok: true });
    expect(await addBuddyTeamMember(db, third)).toEqual({ ok: false, reason: "trip_unavailable" });
    expect(await removeBuddyTeamMember(db, { ...third, member: diver(b.booking.id) })).toEqual({
      ok: false,
      reason: "too_few_members",
    });
    expect(await dissolveBuddyTeam(db, { ...at, teamId })).toEqual({ ok: true });
    expect((await state()).teams).toEqual([]);
  });

  it("keeps each act at the time it was given, with nobody marked an adult unasked", async () => {
    const { db, at, pair, c, state } = await scene();
    const minute = (n: number) => new Date(Date.UTC(2026, 6, 21, 12, n));
    const formed = await formBuddyTeam(db, { ...at, members: pair, now: minute(0) });
    if (!formed.ok) throw new Error("setup: expected a team");
    const third = { ...at, teamId: formed.teamId, member: diver(c.booking.id) };
    await addBuddyTeamMember(db, { ...third, now: minute(1) });
    await removeBuddyTeamMember(db, { ...third, now: minute(2) });
    await dissolveBuddyTeam(db, { ...at, teamId: formed.teamId, now: minute(3) });
    const { trail } = await state();
    expect(trail.map((event) => event.occurredAt)).toEqual([0, 1, 2, 3].map(minute));
    const marks = await db
      .select({ adults: buddyTeamEvents.adultsConfirmed })
      .from(buddyTeamEvents)
      .where(eq(buddyTeamEvents.tripId, at.tripId));
    expect(marks).toEqual([0, 1, 2, 3].map(() => ({ adults: false })));
  });

  it("writes two divers of one name on the trail, never one", async () => {
    const { db, a, b, formed, state } = await scene();
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "Sam Reyes" })
      .where(eq(peopleWithRemoved.id, a.person.id));
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "Sam Reyes" })
      .where(eq(peopleWithRemoved.id, b.person.id));
    await formed();
    expect((await state()).trail[0]?.memberNames).toEqual(["Sam Reyes", "Sam Reyes"]);
  });

  it("forms nothing when one member has no name for the trail", async () => {
    const { db, b, formed, state } = await scene();
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "" })
      .where(eq(peopleWithRemoved.id, b.person.id));
    await expect(formed()).rejects.toThrow("no name");
    expect(await state()).toEqual({ teams: [], trail: [] });
  });
});

it("lets nobody but live staff change a team", async () => {
  const { db, at, a, b, c, formed, state } = await scene();
  const teamId = await formed();
  await addBuddyTeamMember(db, { ...at, teamId, member: diver(c.booking.id) });
  const before = await state();
  const guest = { ...at, teamId, recordedByPersonId: a.person.id };
  const refused = { ok: false, reason: "staff_not_found" };
  const member = diver(b.booking.id);
  expect(await addBuddyTeamMember(db, { ...guest, member })).toEqual(refused);
  expect(await removeBuddyTeamMember(db, { ...guest, member })).toEqual(refused);
  expect(await dissolveBuddyTeam(db, guest)).toEqual(refused);
  expect(await state()).toEqual(before);
});

it("takes an erased name off every act that carries it, and says how many", async () => {
  const { db, at, a, b, c, formed, state } = await scene();
  const teamId = await formed();
  await addBuddyTeamMember(db, { ...at, teamId, member: diver(c.booking.id) });
  const input = { shopId: at.shopId, namePattern: c.person.fullName, replacement: "Erased diver" };
  expect(
    await db.transaction((tx) =>
      redactBuddyTeamNames(tx, { ...input, shopId: crypto.randomUUID() }),
    ),
  ).toBe(0);
  expect(await db.transaction((tx) => redactBuddyTeamNames(tx, input))).toBe(1);
  const { trail } = await state();
  const pair = [a.person.fullName, b.person.fullName];
  expect(trail.map((event) => event.memberNames.toSorted())).toEqual([
    pair.toSorted(),
    [...pair, "Erased diver"].sort(),
  ]);
});

describe("a manifest open on the boat", () => {
  it("hears each change to a team, and no refusal", async () => {
    const { db, at, pair, a, c, state } = await scene();
    const manifest = await manifestOpenOn(db, at.shopId, at.tripId);
    let heard = 0;
    const news = async () => {
      const now = await manifest.refreshes();
      const fresh = now > heard;
      heard = now;
      return fresh;
    };
    const formed = await formBuddyTeam(db, { ...at, members: pair });
    expect(await news()).toBe(true);
    expect(await formBuddyTeam(db, { ...at, members: pair })).toMatchObject({ ok: false });
    expect(await news()).toBe(false);
    if (!formed.ok) throw new Error("setup: expected a team");
    const third = { ...at, teamId: formed.teamId, member: diver(c.booking.id) };
    await addBuddyTeamMember(db, third);
    expect(await news()).toBe(true);
    expect(await addBuddyTeamMember(db, third)).toMatchObject({ ok: false });
    expect(await news()).toBe(false);
    await removeBuddyTeamMember(db, third);
    expect(await news()).toBe(true);
    const last = { ...third, member: diver(a.booking.id) };
    expect(await removeBuddyTeamMember(db, last)).toMatchObject({ ok: false });
    expect(await news()).toBe(false);
    await dissolveBuddyTeam(db, { ...at, teamId: formed.teamId });
    expect(await news()).toBe(true);
    expect(await dissolveBuddyTeam(db, { ...at, teamId: formed.teamId })).toMatchObject({
      ok: false,
    });
    expect(await news()).toBe(false);
    expect((await state()).teams).toEqual([]);
  });
});

it("lists a team by name, and two of one name by their own key", () => {
  const row = (fullName: string, id: string) => ({ fullName, id });
  const [ann, samOne, samTwo] = [row("Ann", "3"), row("Sam", "1"), row("Sam", "2")];
  expect(sortMembers([samTwo, ann, samOne], (member) => member.id)).toEqual([ann, samOne, samTwo]);
  expect(sortMembers([samOne, samTwo, ann], (member) => member.id)).toEqual([ann, samOne, samTwo]);
});
