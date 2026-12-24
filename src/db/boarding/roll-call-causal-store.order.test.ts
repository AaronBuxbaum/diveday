import { expect, it } from "vitest";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { seedCausalRollCallConflict } from "@/test/shop-facts/causal-roll-call-conflict";
import { manifestRollCallReads } from "./roll-call-manifest-reads";

const ctx = fileScopedShopContext();

for (const role of ["diver", "crew"] as const) {
  it(`lists two ${role} statements made in the same instant by their evidence id`, async () => {
    const fact = await seedCausalRollCallConflict(ctx.db, ctx.shop, { role }, nowDate());
    const subject = role === "diver" ? `seat:${fact.bookingId}` : `crew:${fact.personId}`;

    const causal = (await manifestRollCallReads(ctx.db, ctx.shop.id, fact.tripId)).causal;

    expect(causal.contexts.get(`${subject}/after_dive_1`)?.evidence.map((item) => item.id)).toEqual(
      fact.evidenceIds.toSorted(),
    );
  });
}
