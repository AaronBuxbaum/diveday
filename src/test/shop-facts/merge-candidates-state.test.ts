import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { z } from "zod";
import { listDiverMergeCandidates } from "@/db/people/diver-merge-preview";
import { peopleWithRemoved } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { applyFacts } from "./index";

it("creates eight ranked duplicate candidates only when the fact is named", async () => {
  const { db, shop } = await seededShopContext();
  const now = nowDate();
  const context = { db, shop, actorId: "", now };
  const calm = await applyFacts([], context);
  expect(calm).toEqual({});
  expect(
    await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.fullName, "Mara Duplicate Record"),
        ),
      ),
  ).toHaveLength(0);

  const seeded = await applyFacts(["mergeCandidates"], context);
  const made = z
    .object({ sourceId: z.string(), candidateIds: z.array(z.string()) })
    .parse(seeded.mergeCandidates);
  const { sourceId } = made;
  const candidates = await listDiverMergeCandidates(db, shop.id, sourceId);
  expect(candidates.map((candidate) => candidate.fullName)).toEqual(
    Array.from({ length: 8 }, (_, index) => `Mara Duplicate ${String(index + 1).padStart(2, "0")}`),
  );
  expect(candidates.map((candidate) => candidate.id)).toEqual(made.candidateIds);
  expect(candidates.every((candidate) => candidate.reasons.join() === "same_phone")).toBe(true);
});
