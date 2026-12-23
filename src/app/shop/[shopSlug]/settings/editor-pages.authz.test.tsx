import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import type { Permission, Role } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/**
 * **The five editors that left the hub keep the hub's gates**. Each page is invoked directly,
 * outside Next's request scope, so the db handle, better-auth, request headers and Next's two
 * refusals are stubbed — the refusals throw a readable error, as Next's own do, so the test can say
 * where a refused staffer lands.
 */
// The payment half of the rental gate, switchable per test.
const paymentGate = vi.hoisted(() => ({ open: true }));
vi.mock("@/lib/accounts/authz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts/authz")>();
  return {
    ...actual,
    can: (roles: readonly Role[] | undefined, permission: Permission) =>
      (permission !== "managePaymentSettings" || paymentGate.open) && actual.can(roles, permission),
  };
});

import { mustExist } from "@/lib/platform/must-exist";
import { signInAsPerson } from "@/test/harness";
import { instance } from "@/test/narrow";

type EditorPage = (props: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<{ notice?: string }>;
}) => Promise<unknown>;

const PAGES: Record<string, EditorPage> = {
  profile: (await import("./profile/page")).default,
  "dock-day": (await import("./dock-day/page")).default,
  "trip-defaults": (await import("./trip-defaults/page")).default,
  "emergency-reference": (await import("./emergency-reference/page")).default,
  rentals: (await import("./rentals/page")).default,
};

afterEach(() => {
  paymentGate.open = true;
});

async function signedIn(email: string): Promise<void> {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const personId = await seededStaffPersonId(db, shop.id, email);
  await signInAsPerson(personId, { claims: { roles: ["owner", "manager"] } });
}

async function outcome(page: EditorPage, slug = "blue-mantis"): Promise<string> {
  try {
    await page({ params: Promise.resolve({ shopSlug: slug }), searchParams: Promise.resolve({}) });
    return "rendered";
  } catch (error) {
    return instance(error, Error).message;
  }
}

describe("the settings editor pages' gates", () => {
  for (const [route, page] of Object.entries(PAGES)) {
    it(`renders ${route} for an owner`, async () => {
      await signedIn(SEEDED_OWNER_EMAIL);
      expect(await outcome(page)).toBe("rendered");
    });

    it(`refuses ${route} to a captain, with the settings notice`, async () => {
      await signedIn(SEEDED_CAPTAIN_EMAIL);
      expect(await outcome(page)).toBe("REDIRECT:/shop/blue-mantis?notice=settings-not-authorized");
    });

    it(`answers ${route} under another shop's slug with not found`, async () => {
      await signedIn(SEEDED_OWNER_EMAIL);
      expect(await outcome(page, "another-shop")).toBe("NOT_FOUND");
    });
  }

  it("refuses the rentals page, and only it, without payment settings", async () => {
    await signedIn(SEEDED_OWNER_EMAIL);
    paymentGate.open = false;
    for (const route of ["rentals"]) {
      expect(await outcome(mustExist(PAGES[route], route)), route).toBe(
        "REDIRECT:/shop/blue-mantis?notice=settings-not-authorized",
      );
    }
    for (const route of ["profile", "dock-day", "emergency-reference"]) {
      expect(await outcome(mustExist(PAGES[route], route)), route).toBe("rendered");
    }
  });
});
