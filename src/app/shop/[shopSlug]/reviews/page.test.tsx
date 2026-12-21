import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { shops } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import type { Role } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";

/**
 * **Reviews switched off** (the Features page): the Inbox tab and ⌘K entry are gone
 * (`feature-coverage.ts`), and a direct URL lands on the inbox with no error.
 */
const ctx = fileScopedShopContext();

vi.mock("@/features/after-the-dive/recap/recap-pulses.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/after-the-dive/recap/recap-pulses.store")>();
  return { ...actual, listOpenRecapPulses: vi.fn(async () => []) };
});

import {
  listOpenRecapPulses,
  type OpenRecapPulse,
} from "@/features/after-the-dive/recap/recap-pulses.store";
import { Redirected, signInAsPerson } from "@/test/harness";
import ReviewsPage from "../(inbox-section)/reviews/page";

const OPEN_PULSE: OpenRecapPulse = {
  id: "pulse-1",
  categories: ["gear"],
  note: null,
  createdAt: new Date("2026-06-01T12:00:00Z"),
  diverName: "Priya Sharma",
  personId: "person-1",
  tripId: "trip-1",
  tripTitle: "Two-Tank Reef",
  tripStartsAt: new Date("2026-05-31T12:00:00Z"),
};

async function open(role: Role, reviewsEnabled: boolean) {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  await db.update(shops).set({ reviewsEnabled }).where(eq(shops.id, shop.id));
  const member = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes(role));
  if (!member) throw new Error(`the seed has no ${role}`);
  await signInAsPerson(member.personId, { claims: { roles: member.roles } });
  return ReviewsPage({
    params: Promise.resolve({ shopSlug: shop.slug }),
    searchParams: Promise.resolve({}),
  });
}

describe("the Reviews page with reviews switched off", () => {
  it("opens while reviews are on", async () => {
    await expect(open("owner", true)).resolves.toBeTruthy();
  });

  it("redirects to the inbox when no private pulse waits", async () => {
    await expect(open("owner", false)).rejects.toBeInstanceOf(Redirected);
  });

  it("stays open for an owner while a private pulse waits, never for the crew", async () => {
    // The door's own question answers one open pulse; the page's list is left empty.
    vi.mocked(listOpenRecapPulses).mockResolvedValueOnce([OPEN_PULSE]);
    await expect(open("owner", false)).resolves.toBeTruthy();
    vi.mocked(listOpenRecapPulses).mockResolvedValueOnce([OPEN_PULSE]);
    await expect(open("divemaster", false)).rejects.toBeInstanceOf(Redirected);
  });
});
