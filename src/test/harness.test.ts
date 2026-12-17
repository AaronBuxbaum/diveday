import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { cacheLife, cacheTag, revalidatePath, revalidateTag } from "next/cache";
import { cookies, headers } from "next/headers";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { describe, expect, it } from "vitest";
import { auth } from "@/db/accounts/auth";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { personRoles } from "@/db/schema";
import { requireShopSurface, requireStaffSession } from "@/features/accounts/session";
import { fileScopedShopContext } from "@/test/db";
import {
  afterTheSessionGate,
  NotFound,
  Redirected,
  redirectedTo,
  requestWith,
  signInAs,
  signOut,
} from "@/test/harness";

const ctx = fileScopedShopContext();

describe("the database", () => {
  it("is the file's own, this test's transaction", async () => {
    expect(await getDb()).toBe(ctx.db);
  });
});

describe("navigation", () => {
  it("throws a typed redirect that names where it went", () => {
    expect(() => redirect("/shop/x")).toThrow(Redirected);
    expect(() => permanentRedirect("/elsewhere")).toThrow("REDIRECT:/elsewhere");
  });

  it("reads the destination back from an action", async () => {
    expect(
      await redirectedTo(async () => {
        redirect("/shop/blue-mantis?notice=saved");
      }),
    ).toBe("/shop/blue-mantis?notice=saved");
    await expect(redirectedTo(async () => "done")).rejects.toThrow("without redirecting");
  });

  it("throws a typed not-found", () => {
    expect(() => notFound()).toThrow(NotFound);
  });
});

describe("the cache", () => {
  it("records what was revalidated", () => {
    revalidatePath("/shop/blue-mantis/trips");
    revalidateTag("trips", "max");
    expect(revalidatePath).toHaveBeenCalledWith("/shop/blue-mantis/trips");
    expect(revalidateTag).toHaveBeenCalledWith("trips", "max");
  });

  it("starts each test with nothing recorded", () => {
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(cacheLife).not.toHaveBeenCalled();
  });

  it("records a cache lifetime and tag outside a cached scope, where the real ones throw", () => {
    cacheLife("hours");
    cacheTag("shop:blue-mantis");
    expect(cacheLife).toHaveBeenCalledWith("hours");
    expect(cacheTag).toHaveBeenCalledWith("shop:blue-mantis");
  });
});

describe("loading the harness", () => {
  it("imports no database, session or seed module until a helper needs one", () => {
    const source = readFileSync("src/test/harness.ts", "utf8");
    const loaded = [...source.matchAll(/^import (?!type )[^"]*"([^"]+)";$/gm)].map(
      ([, specifier]) => specifier,
    );
    expect(loaded).toEqual(["vitest", "./harness-state", "./next-headers"]);
  });
});

describe("the request", () => {
  it("is empty until a test says otherwise", async () => {
    expect([...(await headers()).keys()]).toEqual([]);
    expect((await cookies()).get("diveday-locale")).toBeUndefined();
  });

  it("carries the headers and cookies a test gives it, and keeps what an action sets", async () => {
    const jar = requestWith({ headers: { "accept-language": "es" }, cookies: { a: "1" } });
    (await cookies()).set("b", "2", { httpOnly: true });
    expect((await headers()).get("accept-language")).toBe("es");
    expect((await cookies()).get("a")?.value).toBe("1");
    expect(jar.options.b).toEqual({ httpOnly: true });
  });
});

describe("signing in", () => {
  it("is signed out by default, and the real staff gate sends the visitor to sign in", async () => {
    expect(await auth()).toBeNull();
    expect(await redirectedTo(() => requireStaffSession())).toBe("/sign-in");
  });

  it("signs in a seeded staff member the live gate accepts", async () => {
    const { personId, shop } = await signInAs("captain");
    const session = await requireStaffSession();
    expect(session.user).toMatchObject({ personId, shopId: shop.id, roles: ["captain"] });
  });

  it("leaves the live permission check to the database", async () => {
    const owner = await signInAs("owner");
    const captain = await signInAs("captain", { claims: { roles: ["owner", "manager"] } });
    expect(await canPerson(ctx.db, ctx.shop.id, owner.personId, "manageStaffAccounts")).toBe(true);
    expect(await canPerson(ctx.db, ctx.shop.id, captain.personId, "manageStaffAccounts")).toBe(
      false,
    );
    expect(
      await redirectedTo(() =>
        requireShopSurface(ctx.shop.slug, {
          allow: "manageStaffAccounts",
          refusal: { notice: "team-not-authorized" },
        }),
      ),
    ).toBe(`/shop/${ctx.shop.slug}?notice=team-not-authorized`);
  });

  it("refuses another shop's slug with a typed not-found", async () => {
    await signInAs("owner");
    await expect(requireShopSurface("another-shop")).rejects.toBeInstanceOf(NotFound);
  });

  it("signs out", async () => {
    await signInAs("divemaster");
    signOut();
    expect(await auth()).toBeNull();
  });

  it("names every seeded role by its first holder", async () => {
    const people = await Promise.all(
      (["owner", "manager", "instructor", "divemaster"] as const).map(
        async (role) => (await signInAs(role)).session.user.email,
      ),
    );
    expect(people).toEqual([
      "dana@demo.invalid",
      "dana@demo.invalid",
      "marcus@demo.invalid",
      "keiko@demo.invalid",
    ]);
  });

  it("refuses to sign in someone the live gate would turn away", async () => {
    await expect(signInAs("assistant_instructor")).rejects.toThrow("who can sign in");
  });
});

describe("a change after the session gate", () => {
  async function rolesOf(personId: string) {
    const rows = await ctx.db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, personId));
    return rows.map((row) => row.role);
  }

  it("lets the staff gate pass on the live roles, then lands before the next read", async () => {
    const { personId } = await signInAs("captain");
    await afterTheSessionGate(() =>
      ctx.db.delete(personRoles).where(eq(personRoles.personId, personId)),
    );
    await getDb();
    expect(await rolesOf(personId)).toEqual(["captain"]);

    expect((await requireStaffSession()).user.personId).toBe(personId);
    expect(await rolesOf(personId)).toEqual(["captain"]);

    expect(await getDb()).toBe(ctx.db);
    expect(await rolesOf(personId)).toEqual([]);
  });

  it("is armed and left unspent at the end of a test", async () => {
    const { personId } = await signInAs("captain");
    await afterTheSessionGate(() =>
      ctx.db.delete(personRoles).where(eq(personRoles.personId, personId)),
    );
    await requireStaffSession();
    expect(await rolesOf(personId)).toEqual(["captain"]);
  });

  it("is gone by the next test", async () => {
    const { personId } = await signInAs("captain");
    await requireStaffSession();
    await getDb();
    expect(await rolesOf(personId)).toEqual(["captain"]);
  });
});
