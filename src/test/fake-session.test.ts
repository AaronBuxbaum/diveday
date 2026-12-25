import { describe, expect, it, vi } from "vitest";
import { auth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import type { ShopSurfaceOptions } from "@/features/accounts/session";
import {
  isLiveShopStaff,
  requireShopSurface,
  requireStaffSession,
} from "@/features/accounts/session";
import { fileScopedShopContext } from "@/test/db";
import {
  MADE_UP_PERSON_ID,
  MADE_UP_SHOP,
  revokeAtFakeGate,
  signInAtFakeGate,
  signOutAtFakeGate,
} from "@/test/fake-session";
import { NotFound, redirectedTo, signInAs, signOut } from "@/test/harness";
import { unreachableDb } from "@/test/staff-session";
import { EMPTY_DB, SENTINEL_DB } from "./sentinel-db";

const ctx = fileScopedShopContext();

describe("the fake staff gate", () => {
  it("is signed out by default and sends the visitor to sign in", async () => {
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in");
    expect(await redirectedTo(() => requireShopSurface(MADE_UP_SHOP.slug))).toBe("/sign-in");
  });

  it("lets a made-up staff member through and turns a made-up diver away", async () => {
    const session = signInAtFakeGate("captain");
    expect(await requireStaffSession()).toBe(session);
    expect(session.user).toMatchObject({
      personId: MADE_UP_PERSON_ID,
      shopId: MADE_UP_SHOP.id,
      shopSlug: MADE_UP_SHOP.slug,
      roles: ["captain"],
    });
    expect(await auth()).toBe(session);
    signInAtFakeGate("diver");
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in");
  });

  it("signs in as whoever the test names, and signs out", async () => {
    signInAtFakeGate(["owner", "manager"], {
      personId: "person-1",
      shop: { id: "shop-1", slug: "blue-mantis" },
      sessionId: "session-1",
    });
    expect((await requireStaffSession()).user).toMatchObject({
      personId: "person-1",
      shopId: "shop-1",
      shopSlug: "blue-mantis",
      roles: ["owner", "manager"],
      sessionId: "session-1",
    });
    signOutAtFakeGate();
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in");
    expect(await auth()).toBeNull();
  });

  it("turns away a revoked staff member whose sign-in still says staff", async () => {
    const session = signInAtFakeGate("captain");
    revokeAtFakeGate();
    expect(session.user.roles).toEqual(["captain"]);
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in?session=ended");
    expect(
      await isLiveShopStaff(
        unreachableDb("the fake gate read the database"),
        MADE_UP_SHOP.id,
        session,
      ),
    ).toBe(false);
    signInAtFakeGate("captain");
    expect(
      await isLiveShopStaff(
        unreachableDb("the fake gate read the database"),
        MADE_UP_SHOP.id,
        await auth(),
      ),
    ).toBe(true);
    signOutAtFakeGate();
    expect(() => revokeAtFakeGate()).toThrow(/needs someone signed in/);
  });

  it("signs a made-up owner in, for the next test to find gone", async () => {
    const session = signInAtFakeGate("owner");
    expect(await requireStaffSession()).toBe(session);
  });

  it("forgets the last test's sign-in", async () => {
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in");
  });
});

describe("the fake shop surface", () => {
  it("hands over the made-up shop on its own slug, and 404s on another", async () => {
    vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
    signInAtFakeGate("crew", { shop: { timezone: "Pacific/Honolulu" } });
    const surface = await requireShopSurface(MADE_UP_SHOP.slug);
    expect(surface.db).toBe(SENTINEL_DB);
    expect(surface.shop).toMatchObject({ id: MADE_UP_SHOP.id, timezone: "Pacific/Honolulu" });
    expect(surface.clock.timeZone).toBe("Pacific/Honolulu");
    await expect(requireShopSurface("another-shop")).rejects.toBeInstanceOf(NotFound);
  });

  it("runs the surface's own check and bounces a refusal with its notice", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    signInAtFakeGate("owner");
    const refusal: ShopSurfaceOptions["refusal"] = {
      notice: "not-authorized",
      landing: ["orders"],
    };
    expect(
      await redirectedTo(() =>
        requireShopSurface(MADE_UP_SHOP.slug, { allow: async () => false, refusal }),
      ),
    ).toBe(`/shop/${MADE_UP_SHOP.slug}/orders?notice=not-authorized`);
    await expect(
      requireShopSurface(MADE_UP_SHOP.slug, { allow: async () => true, refusal }),
    ).resolves.toMatchObject({ shop: { id: MADE_UP_SHOP.id } });
  });

  it("never answers a permission from the made-up role: the live check asks the database", async () => {
    vi.mocked(getDb).mockResolvedValue(unreachableDb("the live permission check ran"));
    signInAtFakeGate("owner");
    await expect(
      requireShopSurface(MADE_UP_SHOP.slug, {
        allow: "manageShopSettings",
        refusal: { notice: "not-authorized", landing: ["orders"] },
      }),
    ).rejects.toThrow("the live permission check ran");
  });
});

describe("the fake live-staff check", () => {
  it("answers for the made-up staff member of the made-up shop only", async () => {
    const session = signInAtFakeGate("divemaster");
    expect(await isLiveShopStaff(EMPTY_DB, MADE_UP_SHOP.id, session)).toBe(true);
    expect(await isLiveShopStaff(EMPTY_DB, "another-shop", session)).toBe(false);
    expect(await isLiveShopStaff(EMPTY_DB, MADE_UP_SHOP.id, null)).toBe(false);
    const diver = signInAtFakeGate("diver");
    expect(await isLiveShopStaff(EMPTY_DB, MADE_UP_SHOP.id, diver)).toBe(false);
  });
});

describe("beside the harness's real sign-in", () => {
  it("refuses to run once a test signs in through the real gate", async () => {
    await signInAs("owner", { db: ctx.db, shop: ctx.shop });
    await expect(requireStaffSession()).rejects.toThrow("a file uses one or the other");
    expect(() => signInAtFakeGate("owner")).toThrow("a file uses one or the other");
    signOut();
  });
});
