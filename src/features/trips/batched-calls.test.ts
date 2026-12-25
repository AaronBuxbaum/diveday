import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertTripRequirements } from "@/db/boarding/readiness";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { sendFlySafeCorrections } from "@/db/safety/fly-safe-correction";
import { listShopFlySafeFollowUps } from "@/db/safety/fly-safe-follow-ups";
import { recordFlySafeTold } from "@/db/safety/fly-safe-told";
import { bookings, diveSites, executedDives, shops, tripDives } from "@/db/schema";
import { LISTED_SHOP_SLUGS } from "@/db/seed/listed-shops";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { createTrip, setTripStatus } from "@/db/trips/trips";
import { noShowSalvage } from "@/features/boarding/no-show";
import { strandedMoveOffer } from "@/features/bookings/move-offer";
import { matchPastedPeople } from "@/features/bookings/paste-list/store";
import { sailedRebooking } from "@/features/bookings/sailed-rebooking";
import { readDayLoadOut } from "@/features/day/today/closeout-reader";
import { sendDueReminders } from "@/features/messages/reminders";
import { getNewDiverPage } from "@/features/people/new-diver-page";
import { waterArea } from "@/features/public-site/water-areas";
import { readWaterToday } from "@/features/public-site/water-today/store";
import { getDiveSitePage } from "@/features/sites/dive-site-page";
import { DAY_MS, HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakeEmail } from "@/test/fakes";
import { countingShopContext, expectQueryCountInvariant } from "@/test/query-count";
import { insertCard, insertShop } from "@/test/rows";

const SIZES = [1, 2, 4];

async function departure(
  db: AppDb,
  shopId: string,
  title: string,
  startsAt: Date,
  extra: Partial<Parameters<typeof createTrip>[1]> = {},
) {
  const trip = await createTrip(db, {
    shopId,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 12,
    plannedDives: 1,
    priceCents: 1_000,
    ...extra,
  });
  if (!trip) throw new Error(`creating ${title} failed`);
  return trip;
}

async function seat(db: AppDb, shopId: string, tripId: string, fullName: string) {
  const booking = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName,
    email: `${fullName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@example.com`,
  });
  if (!booking.ok) throw new Error(booking.reason);
  return booking;
}

const diveAt = (db: AppDb, tripIds: string[], diveSiteId: string) =>
  db.update(tripDives).set({ diveSiteId }).where(inArray(tripDives.tripId, tripIds));

const inDays = (days: number) => new Date(nowMs() + days * DAY_MS);

const askRescue = (db: AppDb, shopId: string, tripId: string) =>
  upsertTripRequirements(db, {
    shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: "rescue",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });

describe("callers whose reads once hid a query per row", () => {
  it("finds every diver who missed the boat another day", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const [site] = await db.select().from(diveSites).where(eq(diveSites.shopId, shop.id)).limit(1);
    if (!site) throw new Error("seeded site missing");
    const missed = await departure(db, shop.id, "Missed", inDays(100));
    const another = await departure(db, shop.id, "Another day", inDays(102));
    await diveAt(db, [missed.id, another.id], site.id);
    const people: string[] = [];
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      while (people.length < size)
        people.push((await seat(db, shop.id, missed.id, `Missed ${people.length}`)).personId);
      ctx.reset();
      const offers = await noShowSalvage(ctx.db, {
        shopId: shop.id,
        tripId: missed.id,
        personIds: people,
        now: missed.startsAt,
      });
      expect([...offers.values()].filter((offer) => offer.kind === "rebook")).toHaveLength(size);
    });
  });

  it("names the next day for everyone on a boat that is home", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const home = await departure(db, shop.id, "Home", inDays(100));
    await departure(db, shop.id, "Next day", inDays(102));
    let seated = 0;
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; seated < size; seated += 1) await seat(db, shop.id, home.id, `Home ${seated}`);
      ctx.reset();
      const lines = await sailedRebooking(ctx.db, {
        shopId: shop.id,
        tripId: home.id,
        now: new Date(home.endsAt.getTime() + HOUR_MS),
        rollCall: { dock: new Map(), afterDive: new Map() },
        homeAt: null,
      });
      expect(lines.size).toBe(size);
    });
  });

  it("offers a called-off seat no boat its diver's card does not cover", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const off = await departure(db, shop.id, "Called off", inDays(2));
    const { bookingId, personId } = await seat(db, shop.id, off.id, "Nora Quinn");
    await insertCard(
      db,
      { shopId: shop.id, personId },
      {
        kind: "level",
        agency: "padi",
        level: "open_water",
        identifier: "OW-NORA",
        status: "verified",
        reviewedAt: nowDate(),
        reviewedByPersonId: personId,
      },
    );
    await setTripStatus(db, { shopId: shop.id, tripId: off.id, status: "cancelled" });
    const open = await departure(db, shop.id, "Open", inDays(20));
    let deep = 0;
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; deep < size; deep += 1)
        await askRescue(
          db,
          shop.id,
          (await departure(db, shop.id, `Rescue ${deep}`, inDays(5 + deep))).id,
        );
      ctx.reset();
      const offer = await strandedMoveOffer(ctx.db, { shopId: shop.id, bookingId, now: nowDate() });
      expect(offer?.tripId).toBe(open.id);
    });
  });

  it("adds up the tanks of every boat in a day", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const day = inDays(200);
    let boats = 0;
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; boats < size; boats += 1) {
        const boat = await departure(db, shop.id, `Boat ${boats}`, day);
        await seat(db, shop.id, boat.id, `Loaded ${boats}`);
      }
      ctx.reset();
      const loadOut = await readDayLoadOut(ctx.db, shop, day);
      if (!loadOut || loadOut === "unread") throw new Error("load-out not read");
      expect(loadOut.departures).toBe(size);
      expect(loadOut.tanks.total).toBeGreaterThanOrEqual(size);
    });
  });

  it("looks up a pasted list and a stopped walk-in party by name", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const boat = await departure(db, shop.id, "Pasted", inDays(90));
    const names = ["Zebedee Quark", "Philomena Voss", "Bartholomew Lind", "Xanthe Okoro"];
    for (const name of names) await seat(db, shop.id, boat.id, name);
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      const pasted = names.slice(0, size).map((fullName) => ({ fullName }));
      const matches = await matchPastedPeople(ctx.db, shop.id, pasted);
      expect(matches.map((match) => match.candidates[0]?.fullName)).toEqual(names.slice(0, size));
    });
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      const page = await getNewDiverPage(ctx.db, shop.id, randomUUID(), {
        confirmName: names[0],
        onFile: names.slice(0, size).map((typedName, row) => ({ row, typedName })),
      });
      expect(page.potentialMatches[0]?.fullName).toBe(names[0]);
      expect(page.onFileRows.map((row) => row.matches[0]?.fullName)).toEqual(names.slice(0, size));
    });
  });

  it("checks the fly-safe hours everyone was told, across the shop and on one boat", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    let told = 0;
    const tell = async (tripId: string, name: string, hours: number) => {
      const { bookingId } = await seat(db, shop.id, tripId, name);
      const recipientEmail = "told@example.com";
      await recordFlySafeTold(db, { shopId: shop.id, bookingId, hours, recipientEmail });
      return bookingId;
    };
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; told < size; told += 1) {
        const boat = await departure(db, shop.id, `Told ${told}`, inDays(100 + 10 * told));
        const bookingId = await tell(boat.id, `Told ${told}`, 24);
        await db
          .update(bookings)
          .set({ flySafeRecipientUnknown: true })
          .where(eq(bookings.id, bookingId));
      }
      ctx.reset();
      expect(await listShopFlySafeFollowUps(ctx.db, { shopId: shop.id })).toHaveLength(size);
    });
    const boat = await departure(db, shop.id, "Rightly told", inDays(300));
    let right = 0;
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; right < size; right += 1) await tell(boat.id, `Right ${right}`, 18);
      ctx.reset();
      const outcome = await sendFlySafeCorrections(ctx.db, {
        shopId: shop.id,
        tripId: boat.id,
        emailProvider: fakeEmail().provider,
      });
      expect(outcome).toEqual({ told: 0, failed: 0, unreached: [] });
    });
  });

  it("gathers the night-before email's fly-safe hours once, before the first goes out", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    let boats = 0;
    const cost: number[] = [];
    for (const size of SIZES) {
      const day = inDays(100 * size);
      for (boats = 0; boats < size; boats += 1) {
        const boat = await departure(db, shop.id, `Night before ${size}-${boats}`, day);
        await seat(db, shop.id, boat.id, `Sleeper ${size}-${boats}`);
      }
      const beforeEachSend: number[] = [];
      ctx.reset();
      await sendDueReminders(ctx.db, {
        now: new Date(day.getTime() - 20 * HOUR_MS),
        emailProvider: {
          async send() {
            beforeEachSend.push(
              ctx.statements.filter((statement) => statement.includes("planned_dives")).length,
            );
            return { status: "sent", providerMessageId: "em_1" };
          },
        },
        appOrigin: null,
      });
      expect(beforeEachSend).toHaveLength(size);
      cost.push(beforeEachSend[0] ?? 0);
    }
    expect(new Set(cost).size, cost.join(", ")).toBe(1);
  });

  it("reads every listed shop's records and boats for an area", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db } = ctx;
    const area = waterArea("key-largo");
    const listed = await getShopBySlug(db, LISTED_SHOP_SLUGS[0]);
    if (!area || !listed) throw new Error("listed shop missing");
    await db.update(shops).set({ searchListingOptOutAt: nowDate() });
    const now = nowDate();
    let open = 0;
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      for (; open < size; open += 1) {
        const shop = await insertShop(db, {
          name: `Reef ${open}`,
          slug: `reef-${open}`,
          timezone: listed.timezone,
          latitude: listed.latitude,
          longitude: listed.longitude,
          morningReportEnabled: true,
        });
        await departure(db, shop.id, `Later ${open}`, new Date(now.getTime() + HOUR_MS));
        const past = await departure(db, shop.id, `Earlier ${open}`, inDays(-1));
        await db.insert(executedDives).values({
          shopId: shop.id,
          tripId: past.id,
          diveNumber: 1,
          exitedAt: new Date(past.startsAt.getTime() + HOUR_MS),
          observedConditions: { visibility: "Good", current: "Light" },
        });
      }
      ctx.reset();
      const page = await readWaterToday(ctx.db, {
        area,
        now,
        readers: { forecast: async () => null, tides: async () => null },
      });
      expect(page.reports).toHaveLength(size);
      expect(page.boats.list).toHaveLength(size);
    });
  });

  it("draws a site's tide lines from every departure's dives", async () => {
    const ctx = await countingShopContext();
    const { uncounted: db, shop } = ctx;
    const [site] = await db
      .update(diveSites)
      .set({ tideStationId: "8723970" })
      .where(eq(diveSites.shopId, shop.id))
      .returning({ id: diveSites.id });
    if (!site) throw new Error("seeded site missing");
    const trips: string[] = [];
    for (let day = 0; day < 4; day += 1)
      trips.push((await departure(db, shop.id, `Tide ${day}`, inDays(0.1 + day / 100))).id);
    await diveAt(db, trips, site.id);
    await expectQueryCountInvariant(ctx, SIZES, async (size) => {
      const page = await getDiveSitePage(ctx.db, shop.id, site.id, {
        tideDepartures: size,
        personId: randomUUID(),
      });
      expect(page?.tideDives).toHaveLength(size);
      expect(page?.tideDives.every(({ dives }) => dives.length > 0)).toBe(true);
    });
  });
});
