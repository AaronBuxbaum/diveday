import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { peopleWithRemoved, personRoles, shops, userAccounts } from "@/db/schema/index";
import type { Role } from "@/lib/accounts/authz";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

/**
 * The failure that matters in `requireShopSurface` is returning at all after deciding against
 * the caller, so every refusal path is asserted to unwind. `notFound()` and `redirect()` throw, as Next's do.
 */

class NotFoundError extends Error {}
class RedirectError extends Error {}

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new NotFoundError("NEXT_NOT_FOUND");
  }),
  redirect: vi.fn((to: string) => {
    throw new RedirectError(to);
  }),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

const { getDb } = await import("@/db/client");
const { auth } = await import("@/db/accounts/auth");
const { headers } = await import("next/headers");
const { isLiveShopStaff, requireShopSurface, requireStaffSession } = await import("./session");

const authMock = vi.mocked(auth);

type Context = Awaited<ReturnType<typeof seededShopContext>>;

let context: Context;

const ctx = fileScopedShopContext();

beforeEach(async () => {
  vi.clearAllMocks();
  context = ctx;
  vi.mocked(getDb).mockResolvedValue(context.db);
});

function signIn(input: { shopId?: string; personId: string; roles?: Role[] }) {
  authMock.mockResolvedValue({
    user: {
      personId: input.personId,
      shopId: input.shopId ?? context.shop.id,
      shopSlug: context.shop.slug,
      roles: input.roles ?? ["captain"],
      name: "Seeded staff",
      email: "seeded-staff@demo.invalid",
    },
  });
}

/** The error a refusal unwound with, or a failure if it returned instead. */
async function refusal(run: () => Promise<unknown>): Promise<Error> {
  let returned: unknown;
  try {
    returned = await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error(
    `requireShopSurface returned instead of refusing: ${JSON.stringify(returned && Object.keys(returned))}`,
  );
}

describe("requireStaffSession", () => {
  it("sends a signed-out visitor to sign in", async () => {
    authMock.mockResolvedValue(null);
    const error = await refusal(() => requireStaffSession());
    expect(error).toBeInstanceOf(RedirectError);
    expect(error.message).toBe("/sign-in");
  });

  it("breaks the warm-cookie redirect loop when the live session has ended", async () => {
    authMock.mockResolvedValue(null);
    vi.mocked(headers).mockResolvedValueOnce(
      new Headers({ cookie: "better-auth.session_token=old" }),
    );
    const error = await refusal(() => requireStaffSession());
    expect(error.message).toBe("/sign-in?session=ended");
  });

  it("sends a signed-in non-staff visitor to sign in", async () => {
    signIn({ personId: "whoever", roles: ["diver"] });
    const error = await refusal(() => requireStaffSession());
    expect(error).toBeInstanceOf(RedirectError);
    expect(error.message).toBe("/sign-in");
  });

  it("passes a real, active staff member through", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const session = await requireStaffSession();
    expect(session.user.personId).toBe(owner);
  });

  /** Sessions are stateless 30-day JWTs, so the cached role claim alone would outlive a disabled account. */
  it("ends a session the moment its account is disabled, even with unchanged JWT claims", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    // The JWT is untouched; only the database row changes.
    signIn({ personId: captain, roles: ["captain"] });
    await context.db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, captain));

    const error = await refusal(() => requireStaffSession());
    expect(error).toBeInstanceOf(RedirectError);
    // `authGateResponse` reads this param, or a warm cookie cache would loop the request back to `/shop/<slug>`.
    expect(error.message).toBe("/sign-in?session=ended");
  });

  it("ends a session for a person removed from the shop entirely, not only a disabled one", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    signIn({ personId: captain, roles: ["captain"] });
    await context.db.delete(personRoles).where(eq(personRoles.personId, captain));

    const error = await refusal(() => requireStaffSession());
    expect(error.message).toBe("/sign-in?session=ended");
  });
});

describe("requireShopSurface", () => {
  it("resolves the session's own shop for a staff member on its slug", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const surface = await requireShopSurface(context.shop.slug);
    expect(surface.shop.id).toBe(context.shop.id);
    expect(surface.session.user.personId).toBe(owner);
    expect(surface.db).toBe(context.db);
    // One clock per request, in the shop's own zone, frozen.
    expect(surface.clock.timeZone).toBe(context.shop.timezone);
    expect(Object.isFrozen(surface.clock)).toBe(true);
  });

  it("sends a signed-out visitor to sign in before it reads anything", async () => {
    authMock.mockResolvedValue(null);
    const error = await refusal(() => requireShopSurface(context.shop.slug));
    expect(error).toBeInstanceOf(RedirectError);
    expect(error.message).toBe("/sign-in");
    // The gate runs first: no shop row is fetched for a visitor with no session.
    expect(getDb).not.toHaveBeenCalled();
  });

  /** The staff layout refuses a mismatched slug too, but this is the copy that travels with the read. */
  it("404s a staff member visiting another shop's slug rather than rendering their own rows", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const error = await refusal(() => requireShopSurface("some-other-shop"));
    expect(error).toBeInstanceOf(NotFoundError);
  });

  it("404s when the session points at a shop row that is gone", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner, shopId: "00000000-0000-4000-8000-000000000000" });
    const error = await refusal(() => requireShopSurface(context.shop.slug));
    expect(error).toBeInstanceOf(NotFoundError);
  });

  it("passes a live gate the staff member's real roles satisfy", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const { canPersonManageShopSettings } = await import("@/db/accounts/authz");
    const surface = await requireShopSurface(context.shop.slug, {
      allow: canPersonManageShopSettings,
      refusal: { notice: "settings-not-authorized" },
    });
    expect(surface.shop.id).toBe(context.shop.id);
  });

  it("redirects with a notice — and does not return — when the live gate refuses", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    // A stale or forged JWT claiming owner: the gate re-reads the database.
    signIn({ personId: captain, roles: ["owner", "manager"] });
    const { canPersonManageShopSettings } = await import("@/db/accounts/authz");
    const error = await refusal(() =>
      requireShopSurface(context.shop.slug, {
        allow: canPersonManageShopSettings,
        refusal: { notice: "settings-not-authorized" },
      }),
    );
    expect(error).toBeInstanceOf(RedirectError);
    expect(error.message).toBe(`/shop/${context.shop.slug}?notice=settings-not-authorized`);
  });

  it("sends a refusal to the landing it was given when Today is the wrong door", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    signIn({ personId: captain });
    const { canPersonManageShopSettings } = await import("@/db/accounts/authz");
    const error = await refusal(() =>
      requireShopSurface(context.shop.slug, {
        allow: canPersonManageShopSettings,
        refusal: { notice: "not-authorized", landing: ["gear"] },
      }),
    );
    expect(error.message).toBe(`/shop/${context.shop.slug}/gear?notice=not-authorized`);
  });

  /** The refusal target goes straight into `redirect()`, so it is built from the resolved `shop.slug`. */
  it("builds the refusal inside this shop's namespace whatever the landing says", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    signIn({ personId: captain });
    const { canPersonManageShopSettings } = await import("@/db/accounts/authz");
    const error = await refusal(() =>
      requireShopSurface(context.shop.slug, {
        allow: canPersonManageShopSettings,
        refusal: { notice: "not-authorized", landing: ["../../admin"] },
      }),
    );
    expect(error.message).toBe(`/shop/${context.shop.slug}/..%2F..%2Fadmin?notice=not-authorized`);
  });

  /** The tenant assert runs before the gate, or another shop's permission question is asked about this staffer. */
  it("404s a mismatched slug before it ever asks the permission gate", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const allow = vi.fn(async () => true);
    const error = await refusal(() =>
      requireShopSurface("some-other-shop", {
        allow,
        refusal: { notice: "settings-not-authorized" },
      }),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect(allow).not.toHaveBeenCalled();
  });

  it("hands the live gate the resolved shop and the session's person", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    signIn({ personId: owner });
    const allow = vi.fn(async () => true);
    await requireShopSurface(context.shop.slug, {
      allow,
      refusal: { notice: "settings-not-authorized" },
    });
    expect(allow).toHaveBeenCalledWith(context.db, context.shop.id, owner);
  });
});

/** Public pages gate a staff-only preview with this, since a diver visitor must not be sent to `/sign-in`. */
describe("isLiveShopStaff", () => {
  it("is false for a signed-out visitor", async () => {
    expect(await isLiveShopStaff(context.db, context.shop.id, null)).toBe(false);
  });

  it("is true for a real, active staff member of this shop", async () => {
    const owner = await seededStaffPersonId(context.db, context.shop.id, SEEDED_OWNER_EMAIL);
    const session = staffSession({
      shopId: context.shop.id,
      shopSlug: context.shop.slug,
      personId: owner,
      roles: ["owner"],
    });
    expect(await isLiveShopStaff(context.db, context.shop.id, session)).toBe(true);
  });

  it("is false for a disabled staffer's stale session, even with unchanged JWT claims", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    await context.db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, captain));
    const session = staffSession({
      shopId: context.shop.id,
      shopSlug: context.shop.slug,
      personId: captain,
    });
    expect(await isLiveShopStaff(context.db, context.shop.id, session)).toBe(false);
  });

  it("is false for a person demoted off every staff role, not only a disabled account", async () => {
    const captain = await seededStaffPersonId(context.db, context.shop.id, SEEDED_CAPTAIN_EMAIL);
    await context.db.delete(personRoles).where(eq(personRoles.personId, captain));
    const session = staffSession({
      shopId: context.shop.id,
      shopSlug: context.shop.slug,
      personId: captain,
    });
    expect(await isLiveShopStaff(context.db, context.shop.id, session)).toBe(false);
  });

  it("is false for a real, active staff member of a different shop", async () => {
    const [otherShop] = await context.db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("failed to insert other shop");
    const [otherPerson] = await context.db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Other Owner", email: "other-owner@example.com" })
      .returning();
    if (!otherPerson) throw new Error("failed to insert other shop’s staff person");
    await context.db.insert(personRoles).values({ personId: otherPerson.id, role: "owner" });
    await context.db.insert(userAccounts).values({
      personId: otherPerson.id,
      email: "other-owner@example.com",
      hashedPassword: "x",
      status: "active",
    });
    const session = staffSession({
      shopId: otherShop.id,
      shopSlug: otherShop.slug,
      personId: otherPerson.id,
      roles: ["owner"],
    });
    expect(await isLiveShopStaff(context.db, context.shop.id, session)).toBe(false);
  });
});
