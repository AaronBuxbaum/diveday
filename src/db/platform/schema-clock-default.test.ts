import { describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson } from "@/test/rows";

// A pinned DIVEDAY_CLOCK has to reach the rows a test creates.
const ctx = fileScopedShopContext();

describe("created_at takes the application clock", () => {
  it("stamps a row inserted without a time with the pinned DIVEDAY_CLOCK", async () => {
    vi.stubEnv("DIVEDAY_CLOCK", "2031-02-03T04:05:06.000Z");
    try {
      const person = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Clock Pinned" });
      expect(person.createdAt.toISOString()).toBe("2031-02-03T04:05:06.000Z");

      vi.stubEnv("DIVEDAY_CLOCK", "2032-07-08T09:10:11.000Z");
      const later = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Clock Moved" });
      expect(later.createdAt.toISOString()).toBe("2032-07-08T09:10:11.000Z");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps an explicit time the caller passes", async () => {
    const explicit = new Date("2020-01-02T03:04:05.000Z");
    const person = await insertPerson(ctx.db, ctx.shop.id, {
      fullName: "Explicit",
      createdAt: explicit,
    });
    expect(person.createdAt.toISOString()).toBe(explicit.toISOString());
  });

  it("leaves the database default in place for raw SQL", async () => {
    const [row] = await ctx.db.select({ createdAt: shops.createdAt }).from(shops).limit(1);
    expect(row.createdAt).toBeInstanceOf(Date);
  });
});
