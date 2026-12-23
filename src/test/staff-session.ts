import { and, eq } from "drizzle-orm";
import type { DiveDaySession } from "@/db/accounts/auth";
import type { AppDb } from "@/db/client";
import { includingRemoved, peopleWithRemoved, personRoles } from "@/db/schema";
import type { Role } from "@/lib/accounts/authz";
import { EMPTY_DB } from "./sentinel-db";

/**
 * Helpers for the server-action authorization tests (`*.authz.test.ts`).
 *
 * Those tests answer a question `src/lib/accounts/authz.test.ts` and
 * `src/db/accounts/authz.test.ts` cannot: the predicates are right, but does the *action*
 * actually call one before it writes? So they run the real exported action
 * against a real seeded database, with only the session and Next's navigation
 * primitives faked — delete a gate line from an action and the matching test
 * goes red.
 *
 * The staff below are the demo shop's own seeded people (`src/db/seed/index.ts`), each
 * with real `person_roles` rows and an active `user_accounts` row, because the
 * gates re-read live roles from the database (`loadActiveStaffRoles`) rather
 * than trusting the session. A made-up person id would fail every gate for the
 * wrong reason.
 */

/** Dana Reyes — owner *and* manager: passes every H-20260724-staff-role-reach gate. */
export const SEEDED_OWNER_EMAIL = "dana@demo.invalid";
/** Sal Moretti — captain: the lowest-privilege seeded staff role, refused by every H-20260724-staff-role-reach gate. */
export const SEEDED_CAPTAIN_EMAIL = "sal@demo.invalid";

/** The seeded staff member's person id, by the email they sign in with. */
export async function seededStaffPersonId(
  db: AppDb,
  shopId: string,
  email: string,
): Promise<string> {
  const [person] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.email, email)))
    .limit(1);
  if (!person) throw new Error(`seeded staff member ${email} missing`);
  return person.id;
}

/**
 * Take the `owner` role off a seeded person, leaving whatever else they hold.
 *
 * The seed's only manager is Dana, who is also the owner
 * (`src/db/seed/cast.ts`), so "owner" and "manager" are the same person and a
 * test that wants to prove an owner-only control is hidden from a *manager*
 * would otherwise prove nothing. Every gate that matters is checked against the
 * database rather than the session's role list, so this demotion is what the
 * page and the action both see — no matching change to `staffSession`'s `roles`
 * is needed, and deliberately so: a stale JWT is exactly the case those gates
 * exist to survive.
 */
export async function demoteOwnerToManager(db: AppDb, personId: string): Promise<void> {
  await db
    .delete(personRoles)
    .where(and(eq(personRoles.personId, personId), eq(personRoles.role, "owner")));
}

/**
 * A session shaped exactly like the one `requireStaffSession()` resolves.
 *
 * `roles` defaults to a *staff* role deliberately: these tests are about what
 * happens after the staff gate passes. Pass an inflated `roles` to model a stale
 * or forged JWT — the H-20260724-staff-role-reach gates must ignore it and re-read the database.
 */
export function staffSession(input: {
  shopId: string;
  shopSlug: string;
  personId: string;
  roles?: Role[];
  name?: string;
  email?: string;
}): DiveDaySession {
  return {
    user: {
      personId: input.personId,
      shopId: input.shopId,
      shopSlug: input.shopSlug,
      roles: input.roles ?? ["captain"],
      name: input.name ?? "Seeded staff",
      email: input.email ?? "seeded-staff@demo.invalid",
    },
  };
}

/** The prefix the `next/navigation` mock in each authz test throws with. */
const REDIRECT_PREFIX = "REDIRECT:";

/**
 * Where the action sent staff. `redirect()` unwinds a server action by throwing,
 * so the mocked one throws too — that is what keeps these tests honest about the
 * writes *after* a refusal never running.
 */
export async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith(REDIRECT_PREFIX)) return message.slice(REDIRECT_PREFIX.length);
    throw error;
  }
  throw new Error("action returned without redirecting");
}

/**
 * A `@/lib/session` mock for tests that set the session through
 * `requireStaffSession`: its `requireShopSurface` takes that session and
 * refuses, with `notFound()`, a slug that is not the session's shop, as the
 * real gate does. Use it as the whole factory:
 * `vi.mock("@/lib/session", async () => (await import("@/test/staff-session")).sessionMockOverStaffSession())`.
 * The test file mocks `next/navigation` and `@/db/client` itself, as before.
 */
export async function sessionMockOverStaffSession() {
  const { vi } = await import("vitest");
  const { getDb } = await import("@/db/client");
  const requireStaffSession = vi.fn<() => Promise<DiveDaySession>>();
  const requireShopSurface = vi.fn(async (shopSlug: string) => {
    const session = await requireStaffSession();
    if (session.user.shopSlug !== shopSlug) (await import("next/navigation")).notFound();
    return {
      session,
      db: await getDb(),
      shop: { id: session.user.shopId, slug: session.user.shopSlug },
    };
  });
  return { requireStaffSession, requireShopSurface };
}

/**
 * A connection that throws on any use, for a test proving a refused action
 * asks the database nothing. The declared pipeline hands the connection out
 * with the session, so the proof is that it is never used, not never opened.
 */
export function unreachableDb<Db extends AppDb = AppDb>(message: string): Db | AppDb {
  return new Proxy(EMPTY_DB, {
    get(_target, key) {
      // Awaiting a value reads `then`; a connection is not a promise.
      if (key === "then") return undefined;
      throw new Error(message);
    },
  });
}
