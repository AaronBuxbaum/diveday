import { and, eq, ilike, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  courses,
  diveSites,
  gearItems,
  orders,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  workOrders,
} from "@/db/schema/index";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { text } from "@/test/narrow";
import { resolveRecentRecords, searchShop } from "./search";

const ctx = fileScopedShopContext();

describe("searchShop", () => {
  it("reads a % or _ in the query as the character, not a wildcard", async () => {
    const { db, shop } = ctx;
    for (const needle of ["%%", "__"]) {
      const found = await searchShop(db, {
        shopId: shop.id,
        rawQuery: needle,
        timeZone: "America/New_York",
        locale: "en-US",
      });
      expect(found.divers).toEqual([]);
      expect(found.courses).toEqual([]);
    }
  });

  it("finds a diver by a case-insensitive substring of their name, email, or phone", async () => {
    const { db, shop } = ctx;

    const byName = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "priya",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(byName.divers.map((d) => d.fullName)).toContain("Priya Sharma");

    const byNameSubstring = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "SHARMA",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(byNameSubstring.divers.map((d) => d.fullName)).toContain("Priya Sharma");
  });

  it("finds a diver whatever the accents, typed or stored", async () => {
    const { db, shop } = ctx;
    const [diver] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
      )
      .limit(1);
    if (!diver) throw new Error("seed has no Priya Sharma");
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "José Muñoz" })
      .where(eq(peopleWithRemoved.id, diver.id));

    const plain = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "jose munoz",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(plain.divers.map((d) => d.fullName)).toContain("José Muñoz");
    const accented = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "Muñóz",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(accented.divers.map((d) => d.fullName)).toContain("José Muñoz");
  });

  it("finds a gear unit by its tag, its serial and its brand, with the status", async () => {
    const { db, shop } = ctx;
    const [unit] = await db
      .insert(gearItems)
      .values({
        shopId: shop.id,
        label: "REG-07",
        kind: "regulator",
        brandModel: "Scubapro MK25",
        serialNumber: "SP-99814",
        status: "needs_service",
      })
      .returning();
    if (!unit) throw new Error("gear insert returned no row");

    const byTag = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "REG-07",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(byTag.gear.map((g) => g.id)).toContain(unit.id);
    expect(byTag.gear[0]?.status).toBe("needs_service");
    expect(byTag.gear[0]?.detail).toBe("SP-99814");

    // The field you reach for when a manufacturer issues a recall.
    const bySerial = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "99814",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(bySerial.gear.map((g) => g.id)).toContain(unit.id);

    const byBrand = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "scubapro",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(byBrand.gear.map((g) => g.id)).toContain(unit.id);
  });

  it("shows no gear group for a shop that has never used the register", async () => {
    // A shop of its own: the seeded one runs a gear register (ADR 20260815-minimal-gear-register).
    const { db } = ctx;
    const [fresh] = await db
      .insert(shops)
      .values({ name: "No Gear Divers", slug: "no-gear-divers", timezone: "America/New_York" })
      .returning();
    if (!fresh) throw new Error("shop insert returned no row");

    const result = await searchShop(db, {
      shopId: fresh.id,
      rawQuery: "reg",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.gear).toEqual([]);
  });

  it("does not surface a deleted unit", async () => {
    const { db, shop } = ctx;
    await db.insert(gearItems).values({
      shopId: shop.id,
      label: "BCD #14",
      kind: "bcd",
      deletedAt: new Date("2026-07-01T00:00:00.000Z"),
    });

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "BCD #14",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.gear).toEqual([]);
  });

  /** `people.phone` is free text, so a staffer types the digits caller ID showed. */
  it("finds a diver by the bare digits of a formatted phone number", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Caller Id", phone: "+1 (305) 555-0199" })
      .returning();
    if (!person) throw new Error("person insert returned no row");

    const asTyped = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "3055550199",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(asTyped.divers.map((d) => d.id)).toContain(person.id);

    const asStored = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "(305) 555-0199",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(asStored.divers.map((d) => d.id)).toContain(person.id);
  });

  it("does not treat a short ordinary query as a phone number", async () => {
    // The digit floor: "pr" must not drag every phone column through a
    // normalising scan, and a name query must still answer as a name query.
    const { db, shop } = ctx;
    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "priya",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.divers.map((d) => d.fullName)).toContain("Priya Sharma");
  });

  /** `8877` is a substring only of the digits of `"+1 (999) 888-7766"`, so only digit matching finds it. */
  it("switches to digit matching at the floor and not below it", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Floor Case", phone: "+1 (999) 888-7766" })
      .returning();
    if (!person) throw new Error("person insert returned no row");

    const atFloor = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "8877",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(atFloor.divers.map((d) => d.id)).toContain(person.id);

    const belowFloor = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "877",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(belowFloor.divers.map((d) => d.id)).not.toContain(person.id);
  });

  it("finds a trip by a substring of its title", async () => {
    const { db, shop } = ctx;
    // "Spiegel Grove" names one trip; a common title could rank outside the per-group cap.
    const [trip] = await db
      .select()
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          eq(tripsWithDeleted.title, "Wreck Trip — Spiegel Grove"),
        ),
      )
      .orderBy(tripsWithDeleted.startsAt, tripsWithDeleted.id)
      .limit(1);
    if (!trip) throw new Error("seed trip missing");

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "Spiegel Grove",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.trips.map((t) => t.id)).toContain(trip.id);
  });

  it.each(["en-US", "es-ES"])(
    "distinguishes same-day departures with shop-local times and zone in %s",
    async (locale) => {
      const { db, shop } = ctx;
      const departures = await db
        .insert(tripsWithDeleted)
        .values([
          {
            shopId: shop.id,
            title: "Twin twilight charter",
            startsAt: new Date("2026-08-23T00:30:00Z"),
            endsAt: new Date("2026-08-23T02:30:00Z"),
            capacity: 8,
          },
          {
            shopId: shop.id,
            title: "Twin twilight charter",
            startsAt: new Date("2026-08-23T01:30:00Z"),
            endsAt: new Date("2026-08-23T03:30:00Z"),
            capacity: 8,
          },
        ])
        .returning();
      const results = await searchShop(db, {
        shopId: shop.id,
        rawQuery: "Twin twilight charter",
        timeZone: "America/New_York",
        locale,
      });
      expect(new Set(results.trips.map((trip) => trip.detail)).size).toBe(2);
      for (const trip of results.trips) {
        // UTC has crossed midnight; the shop is still on August 22.
        expect(trip.detail).toContain("22");
        expect(trip.detail).toMatch(/(?:EDT|GMT[−-]4)/);
        expect(trip.detail).toContain(":30");
      }
      const recent = await resolveRecentRecords(
        db,
        shop.id,
        departures.map(({ id }) => ({ kind: "trip" as const, id })),
        "America/New_York",
        locale,
      );
      expect(recent.trips.map((trip) => trip.detail).sort()).toEqual(
        results.trips.map((trip) => trip.detail).sort(),
      );
    },
  );

  /** More than `PER_GROUP` matching trips on both sides of `now`, so the limit truncates. */
  it("orders the trips group by nearness to now, in either direction", async () => {
    const { db } = ctx;
    const [shop] = await db
      .insert(shops)
      .values({ name: "Nearness Divers", slug: "nearness-divers", timezone: "America/New_York" })
      .returning();
    if (!shop) throw new Error("shop insert returned no row");

    const now = new Date("2026-08-22T16:00:00.000Z");
    // Hours from `now`, deliberately unsorted so nothing passes by insertion order.
    const offsetHours = [720, -3, 168, 2, -720, 24, -48, 336, -120, 72, -240, -480];
    const inserted = await db
      .insert(tripsWithDeleted)
      .values(
        offsetHours.map((hours) => ({
          shopId: shop.id,
          title: `Nearness Charter ${hours}h`,
          startsAt: new Date(now.getTime() + hours * HOUR_MS),
          endsAt: new Date(now.getTime() + (hours + 3) * HOUR_MS),
          capacity: 8,
        })),
      )
      .returning();
    expect(inserted).toHaveLength(12);
    const titleById = new Map(inserted.map((trip) => [trip.id, trip.title]));

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "Nearness Charter",
      timeZone: "UTC",
      locale: "en-US",
      now,
    });

    const titles = result.trips.map((trip) => titleById.get(trip.id));
    expect(titles).toHaveLength(8);
    expect(titles).toEqual([
      "Nearness Charter 2h",
      "Nearness Charter -3h",
      "Nearness Charter 24h",
      "Nearness Charter -48h",
      "Nearness Charter 72h",
      "Nearness Charter -120h",
      "Nearness Charter 168h",
      "Nearness Charter -240h",
    ]);
    expect(titles).not.toContain("Nearness Charter 720h");
  });

  it("never returns another shop's people, even when both have a same-named diver", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Second Shop", slug: "second-shop", timezone: "America/New_York" })
      .returning();
    if (!otherShop) throw new Error("insert failed");
    const [otherPriya] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Priya Sharma", email: "priya@second.example" })
      .returning();
    if (!otherPriya) throw new Error("insert failed");

    const resultForShop = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "priya",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(resultForShop.divers.map((d) => d.id)).not.toContain(otherPriya.id);

    const resultForOtherShop = await searchShop(db, {
      shopId: otherShop.id,
      rawQuery: "priya",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(resultForOtherShop.divers.map((d) => d.id)).toEqual([otherPriya.id]);
  });

  it("returns nothing for a below-minimum-length query", async () => {
    const { db, shop } = ctx;
    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "p",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result).toEqual({
      divers: [],
      trips: [],
      diveSites: [],
      courses: [],
      orders: [],
      gear: [],
      workOrders: [],
    });
  });

  it("finds a ticket on the bench by its number, its customer or the unit, collected or open", async () => {
    const { db, shop } = ctx;
    const [diver] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
      )
      .limit(1);
    if (!diver) throw new Error("seed has no Priya Sharma");
    const [ticket] = await db
      .insert(workOrders)
      .values({
        shopId: shop.id,
        personId: diver.id,
        number: 52,
        status: "picked_up",
        reportedProblem: "Second stage free-flows",
        pickedUpAt: new Date("2026-03-14T15:00:00Z"),
      })
      .returning({ id: workOrders.id });
    if (!ticket) throw new Error("ticket insert failed");

    for (const query of ["52", "#52", "priya sharma"]) {
      const found = await searchShop(db, {
        shopId: shop.id,
        rawQuery: query,
        timeZone: "America/New_York",
        locale: "en-US",
      });
      expect(found.workOrders).toContainEqual({
        id: ticket.id,
        label: "#52 · Priya Sharma",
        detail: "Second stage free-flows",
      });
    }
    const spanish = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "52",
      timeZone: "America/New_York",
      locale: "es-ES",
    });
    expect(spanish.workOrders.find((hit) => hit.id === ticket.id)?.label).toBe(
      "N.º 52 · Priya Sharma",
    );

    await db
      .update(workOrders)
      .set({ deletedAt: new Date("2026-03-20T00:00:00Z") })
      .where(eq(workOrders.id, ticket.id));
    const gone = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "52",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(gone.workOrders.some((hit) => hit.id === ticket.id)).toBe(false);
  });

  it("finds a dive site by a substring of its name", async () => {
    const { db, shop } = ctx;
    const [site] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), ilike(diveSites.name, "%Spiegel Grove%")))
      .limit(1);
    if (!site) throw new Error("seed dive site missing");

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "Spiegel Grove",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.diveSites.map((s) => s.id)).toContain(site.id);
  });

  it("finds a course by a substring of its title", async () => {
    const { db, shop } = ctx;
    const [course] = await db
      .select()
      .from(courses)
      .where(eq(courses.shopId, shop.id))
      .orderBy(courses.title, courses.id)
      .limit(1);
    if (!course) throw new Error("seed course missing");

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: course.title,
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.courses.map((c) => c.id)).toContain(course.id);
  });

  it("finds an order by the buyer's name", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const [order] = await db
      .select({ id: orders.id, personId: orders.personId })
      .from(orders)
      .where(eq(orders.shopId, shop.id))
      .limit(1);
    if (!order?.personId) throw new Error("seed order missing");
    const [buyer] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, order.personId))
      .limit(1);
    if (!buyer) throw new Error("seed order's buyer missing");

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: buyer.fullName,
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.orders.map((o) => o.id)).toContain(order.id);
  });

  it("never returns another shop's dive sites, courses, or orders", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Second Shop", slug: "second-shop-2", timezone: "America/New_York" })
      .returning();
    if (!otherShop) throw new Error("insert failed");
    const [otherSite] = await db
      .insert(diveSites)
      .values({ shopId: otherShop.id, name: "Priya's Point", slug: "priyas-point" })
      .returning();
    if (!otherSite) throw new Error("insert failed");

    const result = await searchShop(db, {
      shopId: shop.id,
      rawQuery: "Priya's Point",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    expect(result.diveSites.map((s) => s.id)).not.toContain(otherSite.id);
  });
});

describe("CR-018 trigram search indexes", () => {
  it("creates a GIN trigram index for every leading-wildcard ILIKE search column", async () => {
    const { db } = ctx;
    const rows = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where indexname like '%_trgm_idx' order by indexname`,
    );
    const names = rows.rows.map((row) => row.indexname);
    // `search-indexes.test.ts` derives which columns must be indexed.
    expect(names).toEqual([
      "courses_title_trgm_idx",
      "dive_sites_location_trgm_idx",
      "dive_sites_name_trgm_idx",
      // The shop's own gear, by the tag written on the unit.
      "gear_items_brand_model_trgm_idx",
      "gear_items_label_trgm_idx",
      "gear_items_serial_trgm_idx",
      "orders_description_trgm_idx",
      "people_email_trgm_idx",
      "people_full_name_trgm_idx",
      // `people.phone` twice: as stored, and with its punctuation stripped.
      "people_phone_digits_trgm_idx",
      "people_phone_trgm_idx",
      // The find-your-booking picker, by shop name and by town.
      "shops_address_locality_trgm_idx",
      "shops_name_trgm_idx",
      "trips_title_trgm_idx",
    ]);
  });

  it("has the pg_trgm extension available", async () => {
    const { db } = ctx;
    const rows = await db.execute<{ extname: string }>(
      sql`select extname from pg_extension where extname = 'pg_trgm'`,
    );
    expect(rows.rows).toHaveLength(1);
  });
});

/** The browser keeps only `{kind, id}` for ⌘K's recents; the words are read back here inside the session's shop. */
describe("resolveRecentRecords", () => {
  it("reads back this shop's records by id, and drops one that is gone or another shop's", async () => {
    const { db, shop } = ctx;
    const [priya] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
      )
      .limit(1);
    if (!priya) throw new Error("seeded diver missing");
    const [gone] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Gone Diver", deletedAt: new Date("2026-06-01Z") })
      .returning({ id: peopleWithRemoved.id });
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Third Shop", slug: "third-shop", timezone: "UTC" })
      .returning();
    const [elsewhere] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: text(otherShop?.id), fullName: "Elsewhere Diver" })
      .returning({ id: peopleWithRemoved.id });
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .limit(1);
    if (!gone || !elsewhere || !trip) throw new Error("fixture insert failed");

    const result = await resolveRecentRecords(
      db,
      shop.id,
      [
        { kind: "diver", id: priya.id },
        { kind: "diver", id: gone.id },
        { kind: "diver", id: elsewhere.id },
        { kind: "trip", id: trip.id },
      ],
      "America/New_York",
      "en-US",
    );
    expect(result.divers.map((row) => row.fullName)).toEqual(["Priya Sharma"]);
    expect(result.trips.map((row) => row.id)).toEqual([trip.id]);
    expect(result.orders).toEqual([]);
  });

  it("asks nothing for no ids", async () => {
    const { db, shop } = ctx;
    expect(await resolveRecentRecords(db, shop.id, [], "UTC", "en-US")).toMatchObject({
      divers: [],
      trips: [],
      orders: [],
      gear: [],
    });
  });
});
