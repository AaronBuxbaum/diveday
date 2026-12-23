import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards, courses, peopleWithRemoved, shops, tripsWithDeleted } from "@/db/schema/index";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { wholeCard, wholeCards } from "@/test/whole-card";
import {
  cardIsLate,
  issuedCardsForTrip,
  listCardsToProcess,
  listCardsToValidate,
  processingQuery,
  setCardProcessed,
} from "./agency-processing";

const ctx = fileScopedShopContext();

describe("processingQuery", () => {
  const card = {
    kind: "level",
    certificationId: "c-1",
    agency: "padi",
    issuedAt: new Date("2026-07-24T15:00:00Z"),
    sessionEndsAt: new Date("2026-07-21T02:30:00Z"),
    processedAt: null,
  } as const;
  const student = {
    fullName: " María del Carmen  Ruiz ",
    dateOfBirth: "1990-04-12",
    email: "maria@processing.example",
  };
  const shop = { padiChecksEnabled: true, timezone: "America/Cancun" };

  it("carries the whole name, and the session's last day in the shop's own zone", () => {
    expect(processingQuery(card, student, shop)).toEqual({
      agency: "padi",
      firstName: "María",
      lastName: "del Carmen Ruiz",
      birthDate: "1990-04-12",
      email: "maria@processing.example",
      certifiedOn: "2026-07-20",
    });
  });

  it("keeps the day of a tap made before the session's last day", () => {
    const early = { ...card, issuedAt: new Date("2026-07-19T15:00:00Z") };
    expect(processingQuery(early, student, shop)?.certifiedOn).toBe("2026-07-19");
  });

  it("sends SSI the student without a certification date, whatever the PADI switch says", () => {
    expect(
      processingQuery({ ...card, agency: "ssi" }, student, { ...shop, padiChecksEnabled: false }),
    ).toEqual({
      agency: "ssi",
      firstName: "María",
      lastName: "del Carmen Ruiz",
      birthDate: "1990-04-12",
      email: "maria@processing.example",
      certifiedOn: null,
    });
  });

  it("offers nothing for another agency, a card already sent, or a shop with PADI checks off", () => {
    expect(processingQuery({ ...card, agency: "naui" }, student, shop)).toBeNull();
    expect(processingQuery({ ...card, processedAt: card.issuedAt }, student, shop)).toBeNull();
    expect(processingQuery(card, student, { ...shop, padiChecksEnabled: false })).toBeNull();
    expect(processingQuery(card, { ...student, fullName: " " }, shop)).toBeNull();
  });
});

async function fixture() {
  const { db, shop } = ctx;
  const now = nowDate();
  const [course] = await db
    .insert(courses)
    .values({
      shopId: shop.id,
      title: "Open Water",
      slug: `processing-ow-${now.getTime()}`,
      agency: "PADI",
      certifiesLevel: "open_water",
    })
    .returning();
  const startsAt = new Date(now.getTime() - 3 * DAY_MS);
  const [session] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "OW weekend",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 8 * 3_600_000),
      capacity: 6,
      courseId: course.id,
    })
    .returning();
  const [priya, tom, old] = await db
    .insert(peopleWithRemoved)
    .values(
      ["Priya Sharma", "Tom Okafor", "Old Card"].map((fullName) => ({
        shopId: shop.id,
        fullName,
        email: `${fullName.split(" ")[0].toLowerCase()}-${now.getTime()}@processing.example`,
      })),
    )
    .returning();
  const card = (personId: string, issuedAt: Date | null) => ({
    kind: "level" as const,
    shopId: shop.id,
    personId,
    agency: "padi" as const,
    level: "open_water" as const,
    status: "verified" as const,
    issuedByShopAt: issuedAt,
    issuedFromTripId: issuedAt ? session.id : null,
    identifier: issuedAt ? null : "OW-12345",
  });
  const [priyaCard, tomCard, oldCard] = await db
    .insert(cards)
    .values(
      wholeCards([
        card(priya.id, new Date(now.getTime() - 2 * DAY_MS)),
        card(tom.id, null),
        card(old.id, new Date(now.getTime() - 120 * DAY_MS)),
      ]),
    )
    .returning();
  const mine = new Set([priya.id, tom.id, old.id]);
  const listed = async () =>
    (await listCardsToProcess(db, shop.id))
      .filter((row) => mine.has(row.personId))
      .map((row) => row.fullName);
  return { db, shop, owner: tom, now, session, priya, priyaCard, tomCard, oldCard, listed };
}

describe("agency processing", () => {
  it("lists a card the shop issued until someone ticks it processed, and the tick comes back off", async () => {
    const { db, shop, owner, now, session, priya, priyaCard, listed } = await fixture();

    // Oldest first, and a 120-day-old card is still on the list (review F5).
    expect(await listed()).toEqual(["Old Card", "Priya Sharma"]);
    expect(
      (await issuedCardsForTrip(db, shop.id, session.id)).get(priya.id)?.processedAt,
    ).toBeNull();

    expect(
      await setCardProcessed(db, {
        shopId: shop.id,
        kind: "level",
        certificationId: priyaCard.id,
        actorPersonId: owner.id,
        processed: true,
        now,
        tripId: session.id,
      }),
    ).toBe(true);
    expect(await listed()).toEqual(["Old Card"]);
    const [stamped] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.id, priyaCard.id), eq(cards.kind, "level")));
    expect(stamped.processedByPersonId).toBe(owner.id);

    await setCardProcessed(db, {
      shopId: shop.id,
      kind: "level",
      certificationId: priyaCard.id,
      actorPersonId: owner.id,
      processed: false,
      now,
    });
    expect(await listed()).toEqual(["Old Card", "Priya Sharma"]);
  });

  it("refuses a card the shop did not issue, or one from another session", async () => {
    const { db, shop, owner, now, tomCard, oldCard } = await fixture();
    expect(
      await setCardProcessed(db, {
        shopId: shop.id,
        kind: "level",
        certificationId: tomCard.id,
        actorPersonId: owner.id,
        processed: true,
        now,
      }),
    ).toBe(false);
    expect(
      await setCardProcessed(db, {
        shopId: shop.id,
        kind: "level",
        certificationId: oldCard.id,
        actorPersonId: owner.id,
        processed: true,
        now,
        tripId: crypto.randomUUID(),
      }),
    ).toBe(false);
  });

  it("lists and ticks the Enriched Air and specialty cards a session issued, not only level cards", async () => {
    const { db, shop, owner, now, session, priya } = await fixture();
    const issued = {
      issuedByShopAt: new Date(now.getTime() - DAY_MS),
      issuedFromTripId: session.id,
    };
    const [nitrox] = await db
      .insert(cards)
      .values(
        wholeCard({
          kind: "nitrox",
          shopId: shop.id,
          personId: priya.id,
          agency: "padi",
          status: "pending",
          identifier: null,
          ...issued,
        }),
      )
      .returning();
    const [deep] = await db
      .insert(cards)
      .values(
        wholeCard({
          kind: "specialty",
          shopId: shop.id,
          personId: priya.id,
          agency: "padi",
          specialty: "deep",
          status: "pending",
          identifier: null,
          ...issued,
        }),
      )
      .returning();
    const kinds = async () =>
      (await listCardsToProcess(db, shop.id))
        .filter((row) => row.personId === priya.id)
        .map((row) => row.what);
    expect(await kinds()).toEqual(
      expect.arrayContaining([
        { kind: "level", level: "open_water" },
        { kind: "nitrox" },
        { kind: "specialty", specialty: "deep" },
      ]),
    );

    for (const [kind, id] of [
      ["nitrox", nitrox.id],
      ["specialty", deep.id],
    ] as const) {
      expect(
        await setCardProcessed(db, {
          shopId: shop.id,
          kind,
          certificationId: id,
          actorPersonId: owner.id,
          processed: true,
          now,
          tripId: session.id,
        }),
      ).toBe(true);
    }
    expect(await kinds()).toEqual([{ kind: "level", level: "open_water" }]);

    // The id is no proof of its kind: a nitrox id ticked as a level card changes nothing.
    expect(
      await setCardProcessed(db, {
        shopId: shop.id,
        kind: "level",
        certificationId: nitrox.id,
        actorPersonId: owner.id,
        processed: false,
        now,
      }),
    ).toBe(false);
    const [stillProcessed] = await db
      .select({ at: cards.processedWithAgencyAt })
      .from(cards)
      .where(and(eq(cards.id, nitrox.id), eq(cards.kind, "nitrox")));
    expect(stillProcessed?.at).toEqual(now);
  });

  it("refuses the processed stamp on a specialty card the shop did not issue", async () => {
    const { db, shop, priya, now, owner } = await fixture();
    await expect(
      db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: priya.id,
        kind: "specialty",
        shopId: shop.id,
        personId: priya.id,
        agency: "padi",
        specialty: "wreck",
        status: "verified",
        identifier: "W-1",
        processedWithAgencyAt: now,
        processedByPersonId: owner.id,
      }),
    ).rejects.toThrow();
  });

  it("never lists another shop's cards", async () => {
    const { db, shop } = await fixture();
    const [other] = await db
      .insert(shops)
      .values({
        name: "Elsewhere",
        slug: `elsewhere-${crypto.randomUUID().slice(0, 8)}`,
        timezone: "UTC",
      })
      .returning();
    const theirs = await listCardsToProcess(db, other.id);
    expect(theirs).toEqual([]);
    expect((await listCardsToProcess(db, shop.id)).length).toBeGreaterThan(0);
  });

  it("calls a card late after 30 days, and never before", () => {
    const now = nowDate();
    expect(cardIsLate(new Date(now.getTime() - 30 * DAY_MS), now)).toBe(false);
    expect(cardIsLate(new Date(now.getTime() - 31 * DAY_MS), now)).toBe(true);
  });
});

describe("cards to validate", () => {
  it("lists a live pending card until it is verified or removed, oldest first", async () => {
    const { db, shop } = ctx;
    const now = nowDate();
    const [ann, ben] = await db
      .insert(peopleWithRemoved)
      .values(
        ["Ann Validate", "Ben Validate"].map((fullName) => ({
          shopId: shop.id,
          fullName,
          email: `${fullName.split(" ")[0].toLowerCase()}-${now.getTime()}@validate.example`,
        })),
      )
      .returning();
    const [annCard, benCard] = await db
      .insert(cards)
      .values(
        wholeCards([
          {
            kind: "level" as const,
            shopId: shop.id,
            personId: ann.id,
            agency: "padi" as const,
            level: "open_water" as const,
            status: "pending" as const,
            identifier: "OW-777",
          },
          {
            kind: "level" as const,
            shopId: shop.id,
            personId: ben.id,
            agency: "ssi" as const,
            level: "open_water" as const,
            status: "verified" as const,
            identifier: "OW-888",
          },
        ]),
      )
      .returning();
    const mine = async () =>
      (await listCardsToValidate(db, shop.id)).filter((row) =>
        [ann.id, ben.id].includes(row.personId),
      );
    expect((await mine()).map((row) => [row.fullName, row.identifier])).toEqual([
      ["Ann Validate", "OW-777"],
    ]);
    expect(benCard.status).toBe("verified");
    await db
      .update(cards)
      .set({
        deletionKind: "system" as const,
        deletedAt: now,
      })
      .where(eq(cards.id, annCard.id));
    expect(await mine()).toEqual([]);
  });
});
