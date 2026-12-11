import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { peopleWithRemoved, shops } from "@/db/schema";
import { createDiver } from "@/features/people/divers/store";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

/**
 * The merge preview's capture prints two records' "Added" dates, and both
 * read the database's wall clock until the `pinAddedDate` fact pins them.
 */

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});

const { getDb } = await import("@/db/client");
const { POST } = await import("./route");

const secret = "e2e-test-secret";

function pinRequest(args: Record<string, unknown>) {
  return new Request("http://localhost/api/test/shop", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ facts: [{ name: "pinAddedDate", ...args }] }),
  });
}

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("DIVEDAY_E2E_SECRET", secret);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the pinAddedDate fact", () => {
  it("stamps every live record of the name with the app's clock, and no one else", async () => {
    const { db, shop } = ctx;
    vi.mocked(getDb).mockResolvedValue(db);
    await createDiver(db, {
      shopId: shop.id,
      fullName: "Priya Sharma",
      email: "priya.duplicate@example.com",
    });

    // Rows added long ago, as the e2e database's seed leaves them.
    await db.update(peopleWithRemoved).set({ createdAt: new Date("2020-01-01T00:00:00Z") });

    const response = await POST(pinRequest({ fullName: "Priya Sharma" }));
    expect(response.status).toBe(200);
    expect((await response.json()).values).toEqual({ pinAddedDate: { pinned: 2 } });

    const priyas = await db
      .select({ created: peopleWithRemoved.createdAt })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
      );
    expect(priyas.map((row) => row.created.getTime())).toEqual([
      nowDate().getTime(),
      nowDate().getTime(),
    ]);
    const [tom] = await db
      .select({ created: peopleWithRemoved.createdAt })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Tom Okafor")),
      );
    expect(tom?.created.getTime()).not.toBe(nowDate().getTime());
  }, 60_000);

  it("refuses a shop that is not the demo, and pins nothing", async () => {
    const { db, shop } = ctx;
    vi.mocked(getDb).mockResolvedValue(db);
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    await db.update(peopleWithRemoved).set({ createdAt: new Date("2020-01-01T00:00:00Z") });

    const response = await POST(pinRequest({ fullName: "Priya Sharma" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_available" });

    const [priya] = await db
      .select({ created: peopleWithRemoved.createdAt })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
      );
    expect(priya?.created.getTime()).not.toBe(nowDate().getTime());
  }, 60_000);

  it("refuses a name longer than any person's", async () => {
    const response = await POST(pinRequest({ fullName: "x".repeat(201) }));
    expect(response.status).toBe(400);
  });
});
