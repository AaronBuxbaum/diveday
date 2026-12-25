import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { getDiverMergePreview } from "@/db/people/diver-merge-preview";
import { peopleWithRemoved, personRoles, rollCallEventsBothSubjects } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { anonymizeDiver } from "@/features/records/anonymize";
import { fileScopedShopContext } from "@/test/db";
import {
  insertPerson,
  insertRoles,
  insertShop,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { recordCrewRollCall } from "./manifests";
import { crewSubject } from "./roll-call-subject";

const fileCtx = fileScopedShopContext({ history: true });

async function erasureFixtures() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return { db, shop, owner };
}

describe("anonymizeDiver — a real merged diver chain", () => {
  it("erases personal fields across more than 64 ordinary merges", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const first = await insertPerson(db, shop.id, {
      fullName: "Deep Chain Diver",
      email: "deep-chain-old@example.test",
      dateOfBirth: "1990-04-02",
    });

    // Build the chain only through the ordinary merge writer. Each source has
    // diver data and no staff history, satisfying the live merge guards.
    let sourceId = first.id;
    const chainIds = [first.id];
    for (let index = 2; index <= 66; index += 1) {
      const survivor = await insertPerson(db, shop.id, {
        fullName: "Deep Chain Diver",
        dateOfBirth: "1990-04-02",
      });
      const merged = await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: sourceId,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      });
      expect(merged).toMatchObject({ ok: true });
      sourceId = survivor.id;
      chainIds.push(survivor.id);
    }

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: sourceId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);
    const rows = await db
      .select({
        id: peopleWithRemoved.id,
        fullName: peopleWithRemoved.fullName,
        email: peopleWithRemoved.email,
      })
      .from(peopleWithRemoved)
      .where(inArray(peopleWithRemoved.id, chainIds));
    expect(rows).toHaveLength(66);
    expect(rows.every((row) => row.fullName === "[anonymized]" && row.email === null)).toBe(true);
  });
});

describe("anonymizeDiver — a third-party roll-call note that names the diver", () => {
  it("leaves another crew member's note untouched, whoever it names", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const source = await insertPerson(db, shop.id, {
      fullName: "Rose Chen",
      dateOfBirth: "1990-04-02",
      roles: [],
    });
    const erased = await insertPerson(db, shop.id, {
      fullName: "Adaeze Nwosu",
      dateOfBirth: "1990-04-02",
      roles: [],
    });
    await insertRoles(db, source.id, "diver");
    await insertRoles(db, erased.id, "diver");
    const preview = await getDiverMergePreview(db, {
      shopId: shop.id,
      personId: source.id,
      survivorId: erased.id,
    });
    if (!preview) throw new Error("expected a same-shop diver merge preview");
    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: erased.id,
      actorPersonId: owner.id,
      acknowledged: preview.acknowledgement,
    });
    expect(merged.ok).toBe(true);
    const namesake = await insertPerson(db, shop.id, {
      fullName: "Rose Chen",
      dateOfBirth: "1988-07-12",
    });
    const otherShop = await insertShop(db, {
      name: "Other Crew Note Shop",
      slug: `other-crew-note-${shop.id.slice(0, 8)}`,
      timezone: "UTC",
    });
    if (!erased || !otherShop) throw new Error("fixture insert failed");
    const otherPerson = await insertPerson(db, otherShop.id, { fullName: "Other Crew Member" });
    const shopTrip = await insertTrip(db, shop.id, {
      title: "Crew Note Dive",
      startsAt: new Date("2026-11-01T12:00:00.000Z"),
      endsAt: new Date("2026-11-01T15:00:00.000Z"),
      capacity: 8,
    });
    const otherTrip = await insertTrip(db, otherShop.id, {
      title: "Other Shop Dive",
      startsAt: new Date("2026-11-01T12:00:00.000Z"),
      endsAt: new Date("2026-11-01T15:00:00.000Z"),
      capacity: 8,
    });
    if (!shopTrip || !otherTrip) throw new Error("fixture insert failed");
    const occurredAt = new Date("2026-10-20T12:00:00.000Z");
    await insertTripAssignment(db, { shopId: shop.id, tripId: shopTrip.id, personId: owner.id });
    for (const note of [
      "Last saw Bob with Rose Chen at the stern.",
      "Adaeze checked the oxygen bank before departure.",
      "The rose was left by the tank.",
      "Rose Chen was in the office all morning.",
      "Bob checked the oxygen bank before departure.",
    ]) {
      const written = await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: shopTrip.id,
        personId: owner.id,
        recordedByPersonId: owner.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
        occurredAt,
        note,
      });
      expect(written).toMatchObject({ ok: true });
    }
    await seedRollCallEvidence(db, {
      shopId: otherShop.id,
      tripId: otherTrip.id,
      ...crewSubject(otherPerson.id),
      recordedByPersonId: otherPerson.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      occurredAt,
      note: "Last saw Bob with Rose Chen at the stern.",
    });
    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: erased.id,
      actorPersonId: owner.id,
    });
    expect(result.ok).toBe(true);
    const sameShopEvents = await db
      .select({ note: rollCallEventsBothSubjects.note })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, shop.id),
          eq(rollCallEventsBothSubjects.tripId, shopTrip.id),
        ),
      )
      .orderBy(rollCallEventsBothSubjects.id);
    // Erasure removes the person's own data, not other people's sentences that
    // mention them.
    expect(sameShopEvents.map((event) => event.note).sort()).toEqual(
      [
        "Last saw Bob with Rose Chen at the stern.",
        "Adaeze checked the oxygen bank before departure.",
        "The rose was left by the tank.",
        "Rose Chen was in the office all morning.",
        "Bob checked the oxygen bank before departure.",
      ].sort(),
    );
    const [foreignEvent] = await db
      .select({ note: rollCallEventsBothSubjects.note })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, otherShop.id),
          eq(rollCallEventsBothSubjects.tripId, otherTrip.id),
        ),
      );
    expect(foreignEvent?.note).toBe("Last saw Bob with Rose Chen at the stern.");
    const [unrelatedNamesake] = await db
      .select({ fullName: peopleWithRemoved.fullName })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, namesake.id));
    expect(unrelatedNamesake?.fullName).toBe("Rose Chen");
  });
});
