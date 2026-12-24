import { describe, expect, it } from "vitest";
import { getDiverProfile } from "@/features/people/divers/diver-profile";
import { createDiver } from "@/features/people/divers/store";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";

const ctx = fileScopedShopContext();

describe("diver profile card ordering", () => {
  it("orders tied creation times deterministically and keeps newer cards first", async () => {
    const { db, shop } = ctx;
    const diver = await createDiver(db, { shopId: shop.id, fullName: "Tied card diver" });
    if (!diver) throw new Error("could not create diver");
    const tiedAt = new Date("2026-10-28T12:00:00.000Z");
    const newestAt = new Date("2026-10-28T12:01:00.000Z");

    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "level",
        id: "00000000-0000-4000-8000-000000000102",
        agency: "ssi",
        level: "open_water",
        identifier: "B",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "level",
        id: "00000000-0000-4000-8000-000000000101",
        agency: "gue",
        level: "open_water",
        identifier: "A",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "level",
        id: "00000000-0000-4000-8000-000000000103",
        agency: "padi",
        level: "rescue",
        identifier: "NEW",
        createdAt: newestAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "specialty",
        id: "00000000-0000-4000-8000-000000000202",
        agency: "ssi",
        specialty: "deep",
        identifier: "B",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "specialty",
        id: "00000000-0000-4000-8000-000000000201",
        agency: "gue",
        specialty: "deep",
        identifier: "A",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "specialty",
        id: "00000000-0000-4000-8000-000000000203",
        agency: "padi",
        specialty: "wreck",
        identifier: "NEW",
        createdAt: newestAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "nitrox",
        id: "00000000-0000-4000-8000-000000000302",
        agency: "ssi",
        identifier: "B",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "nitrox",
        id: "00000000-0000-4000-8000-000000000301",
        agency: "gue",
        identifier: "A",
        createdAt: tiedAt,
      },
    );
    await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        kind: "nitrox",
        id: "00000000-0000-4000-8000-000000000303",
        agency: "padi",
        identifier: "NEW",
        createdAt: newestAt,
      },
    );

    const first = await getDiverProfile(db, shop.id, diver.id);
    const second = await getDiverProfile(db, shop.id, diver.id);
    expect(first?.certifications.map(({ id }) => id)).toEqual([
      "00000000-0000-4000-8000-000000000103",
      "00000000-0000-4000-8000-000000000102",
      "00000000-0000-4000-8000-000000000101",
    ]);
    expect(first?.specialtyCertifications.map(({ id }) => id)).toEqual([
      "00000000-0000-4000-8000-000000000203",
      "00000000-0000-4000-8000-000000000202",
      "00000000-0000-4000-8000-000000000201",
    ]);
    expect(first?.nitroxCertifications.map(({ id }) => id)).toEqual([
      "00000000-0000-4000-8000-000000000303",
      "00000000-0000-4000-8000-000000000302",
      "00000000-0000-4000-8000-000000000301",
    ]);
    expect(second?.certifications.map(({ id }) => id)).toEqual(
      first?.certifications.map(({ id }) => id),
    );
    expect(second?.specialtyCertifications.map(({ id }) => id)).toEqual(
      first?.specialtyCertifications.map(({ id }) => id),
    );
    expect(second?.nitroxCertifications.map(({ id }) => id)).toEqual(
      first?.nitroxCertifications.map(({ id }) => id),
    );
  });
});
