import { afterEach, beforeEach, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import type { ShopSurface, ShopSurfaceOptions } from "@/features/accounts/session";
import type { Role } from "@/lib/accounts/authz";
import { NotFound, Redirected, request } from "./harness-state";

type MadeUpShop = ShopSurface["shop"];

export type MadeUpStaff = {
  personId?: string;
  shop?: Partial<MadeUpShop>;
  name?: string;
  email?: string;
  userAccountId?: string;
  sessionId?: string;
};

export const MADE_UP_SHOP = Object.freeze({
  id: "made-up-shop",
  slug: "made-up-shop",
  name: "Made-up Shop",
  timezone: "UTC",
  defaultLocale: "en-US",
});

export const MADE_UP_PERSON_ID = "made-up-person";

const fake: {
  session: DiveDaySession | null;
  shop: Partial<MadeUpShop> & Pick<MadeUpShop, "id" | "slug">;
  revoked: boolean;
} = {
  session: null,
  revoked: false,
  shop: MADE_UP_SHOP,
};

function refuseTheRealSignIn(): void {
  if (request.session !== null && request.session !== fake.session)
    throw new Error(
      "this file fakes the staff gate with @/test/fake-session, and something signed in through the real one (signInAs or signInAsPerson from @/test/harness); a file uses one or the other",
    );
}

async function fakeGate(): Promise<DiveDaySession> {
  refuseTheRealSignIn();
  const session = fake.session;
  if (!session) throw new Redirected("/sign-in");
  const { isStaff } = await import("@/lib/accounts/authz");
  if (!isStaff(session.user.roles)) throw new Redirected("/sign-in");
  if (fake.revoked) throw new Redirected("/sign-in?session=ended");
  return session;
}

async function fakeShopSurface(
  shopSlug: string,
  options: ShopSurfaceOptions = {},
): Promise<ShopSurface> {
  const session = await fakeGate();
  const { getDb } = await import("@/db/client");
  const db = await getDb();
  const { aShop } = await import("./shop");
  const shop = aShop(fake.shop);
  if (shop.slug !== shopSlug) throw new NotFound();
  if (options.allow) {
    const { passesGate } = await import("@/features/accounts/person-gate");
    if (!(await passesGate(db, shop.id, session.user.personId, options.allow))) {
      const { noticeUrl, shopPath } = await import("@/lib/platform/staff-notices");
      throw new Redirected(
        noticeUrl(shopPath(shop.slug, ...(options.refusal.landing ?? [])), options.refusal.notice),
      );
    }
  }
  const { shopClock } = await import("@/features/day/shop-clock");
  return { session, db, shop, clock: shopClock(shop) };
}

async function fakeLiveShopStaff(
  _db: unknown,
  shopId: string,
  session: DiveDaySession | null,
): Promise<boolean> {
  refuseTheRealSignIn();
  const signedIn = fake.session;
  if (!session?.user || !signedIn || fake.revoked) return false;
  if (session.user.personId !== signedIn.user.personId || shopId !== fake.shop.id) return false;
  const { isStaff } = await import("@/lib/accounts/authz");
  return isStaff(signedIn.user.roles);
}

const gate = {
  requireStaffSession: vi.fn(fakeGate),
  requireShopSurface: vi.fn(fakeShopSurface),
  isLiveShopStaff: vi.fn(fakeLiveShopStaff),
};

vi.mock("@/features/accounts/session", () => gate);

export function signInAtFakeGate(
  roles: Role | readonly [Role, ...Role[]],
  who: MadeUpStaff = {},
): DiveDaySession {
  refuseTheRealSignIn();
  const shop = { ...MADE_UP_SHOP, ...who.shop };
  fake.shop = shop;
  fake.session = {
    user: {
      personId: who.personId ?? MADE_UP_PERSON_ID,
      shopId: shop.id,
      shopSlug: shop.slug,
      roles: typeof roles === "string" ? [roles] : [...roles],
      name: who.name ?? "Made-up staff",
      email: who.email ?? "made-up-staff@example.invalid",
      ...(who.userAccountId === undefined ? {} : { userAccountId: who.userAccountId }),
      ...(who.sessionId === undefined ? {} : { sessionId: who.sessionId }),
    },
  };
  fake.revoked = false;
  request.session = fake.session;
  return fake.session;
}

export function revokeAtFakeGate(): void {
  refuseTheRealSignIn();
  if (!fake.session) throw new Error("revokeAtFakeGate needs someone signed in at the fake gate");
  fake.revoked = true;
}

export function signOutAtFakeGate(): void {
  refuseTheRealSignIn();
  fake.session = null;
  fake.revoked = false;
  fake.shop = MADE_UP_SHOP;
  request.session = null;
}

beforeEach(() => {
  fake.session = null;
  fake.revoked = false;
  fake.shop = MADE_UP_SHOP;
  gate.requireStaffSession.mockReset().mockImplementation(fakeGate);
  gate.requireShopSurface.mockReset().mockImplementation(fakeShopSurface);
  gate.isLiveShopStaff.mockReset().mockImplementation(fakeLiveShopStaff);
});

afterEach(refuseTheRealSignIn);
