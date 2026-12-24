import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { personRoles, userAccounts } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import {
  insertAll,
  insertBooking,
  insertCard,
  insertCourse,
  insertDiveSite,
  insertEach,
  insertInterest,
  insertPerson,
  insertShop,
  insertStaff,
  insertTrip,
  insertTripAssignment,
} from "./rows";

describe("row builders", () => {
  it("build a shop's person, departure, seat and crew from nothing but their ids", async () => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);
    const person = await insertPerson(db, shop.id);
    const trip = await insertTrip(db, shop.id);
    const seat = { shopId: shop.id, tripId: trip.id, personId: person.id };

    expect(await insertBooking(db, seat)).toMatchObject({ ...seat, bookedAs: "diver" });
    await insertTripAssignment(db, seat);
    expect(person.origin).toBe("counter");
    expect(
      await db.select().from(personRoles).where(eq(personRoles.personId, person.id)),
    ).toMatchObject([{ role: "diver" }]);
  });

  it("sell a seat as the participant type it was asked for", async () => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);
    const person = await insertPerson(db, shop.id);
    const trip = await insertTrip(db, shop.id);

    const booking = await insertBooking(
      db,
      { shopId: shop.id, tripId: trip.id, personId: person.id },
      { bookedAs: "snorkeler" },
    );

    expect(booking.participantType).toBe("snorkeler");
  });

  it("make a row per item in order, taking a whole row as the card it describes", async () => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);
    const person = await insertPerson(db, shop.id);
    const holder = { shopId: shop.id, personId: person.id };

    const rows = await insertEach(
      [
        { ...holder, kind: "specialty" as const },
        { ...holder, kind: "nitrox" as const },
      ],
      (row) => insertCard(db, row),
    );

    expect(rows).toMatchObject([
      { kind: "specialty", specialty: "deep", level: null },
      { kind: "nitrox", specialty: null, level: null },
    ]);
  });

  it.each(["level", "specialty", "nitrox"] as const)("file a %s card", async (kind) => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);
    const person = await insertPerson(db, shop.id);

    const card = await insertCard(db, { shopId: shop.id, personId: person.id }, { kind });

    expect(card).toMatchObject({ kind, status: "pending" });
  });

  it("give staff their roles and an account, or no account when asked", async () => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);
    const captain = await insertStaff(db, shop.id, ["captain"]);
    const rostered = await insertStaff(db, shop.id, ["divemaster"], { account: null });

    const accounts = await db.select({ personId: userAccounts.personId }).from(userAccounts);

    expect(accounts).toContainEqual({ personId: captain.id });
    expect(accounts).not.toContainEqual({ personId: rostered.id });
  });

  it("build catalog rows and a list of them, in order, from the columns a test names", async () => {
    const { db } = await seededShopContext();
    const shop = await insertShop(db);

    const courses = await insertAll(db, insertCourse, [
      { shopId: shop.id, title: "First" },
      { shopId: shop.id },
    ]);
    const site = await insertDiveSite(db, { shopId: shop.id });
    const ask = await insertInterest(db, {
      shopId: shop.id,
      scope: "date",
      interest: "a night dive",
    });

    expect(courses.map((course) => course.title)).toEqual(["First", "Test course"]);
    expect(site.name).toBe("Test site");
    expect(ask).toMatchObject({ scope: "date", askedBy: "diver" });
  });
});
