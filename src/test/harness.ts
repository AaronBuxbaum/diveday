import { beforeEach, onTestFinished, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import type { AppDb } from "@/db/client";
import type { staffDefs } from "@/db/seed/cast";
import type { Role } from "@/lib/accounts/authz";
import type { TestShop } from "./db";
import { Redirected, request, resetRequest } from "./harness-state";
import { cookieJar } from "./next-headers";

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: vi.fn(async () => (await import("./db")).theFileContext().db),
}));

vi.mock("next/navigation", async (importOriginal) => {
  const { NotFound, Redirected } = await import("./harness-state");
  return {
    ...(await importOriginal<typeof import("next/navigation")>()),
    redirect: vi.fn((to: string): never => {
      throw new Redirected(to);
    }),
    permanentRedirect: vi.fn((to: string): never => {
      throw new Redirected(to);
    }),
    notFound: vi.fn((): never => {
      throw new NotFound();
    }),
  };
});

vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  refresh: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));

vi.mock("next/headers", async (importOriginal) => {
  const { request } = await import("./harness-state");
  return {
    ...(await importOriginal<typeof import("next/headers")>()),
    headers: vi.fn(async () => request.headers),
    cookies: vi.fn(async () => request.cookies),
  };
});

vi.mock("@/db/accounts/auth", async (importOriginal) => {
  const { request } = await import("./harness-state");
  return {
    ...(await importOriginal<typeof import("@/db/accounts/auth")>()),
    auth: vi.fn(async () => request.session),
  };
});

export { NotFound, Redirected } from "./harness-state";

beforeEach(resetRequest);

export function requestWith(init: { headers?: HeadersInit; cookies?: Record<string, string> }) {
  request.headers = new Headers(init.headers);
  request.cookies = cookieJar(init.cookies);
  return request.cookies;
}

export type SeededStaffRole = (typeof staffDefs)[number]["roles"][number];

export type SignedIn = { personId: string; shop: TestShop; session: DiveDaySession };

type SessionClaims = { roles?: Role[]; shop?: { id: string; slug: string } };

type SignInOptions = { claims?: SessionClaims; db?: AppDb; shop?: TestShop };

export async function signInAs(
  role: SeededStaffRole,
  options: SignInOptions = {},
): Promise<SignedIn> {
  const { db, shop } = await target(options);
  const [{ DEV_STAFF_LOGINS }, { staffDefs }, { seededStaffPersonId }] = await Promise.all([
    import("@/db/demo/dev-credentials"),
    import("@/db/seed/cast"),
    import("./staff-session"),
  ]);
  const member = staffDefs.find(
    (candidate) =>
      (candidate.roles as readonly Role[]).includes(role) &&
      Object.values(DEV_STAFF_LOGINS).some(
        (login) => login.email === `${candidate.local}@demo.invalid`,
      ),
  );
  if (!member) throw new Error(`no seeded staff member who can sign in holds ${role}`);
  const personId = await seededStaffPersonId(db, shop.id, `${member.local}@demo.invalid`);
  return signInAsPerson(personId, { ...options, db, shop });
}

export async function signInAsPerson(
  personId: string,
  options: SignInOptions = {},
): Promise<SignedIn> {
  const { db, shop } = await target(options);
  const [{ and, eq }, { people }, { staffSession }] = await Promise.all([
    import("drizzle-orm"),
    import("@/db/schema"),
    import("./staff-session"),
  ]);
  const [person] = await db
    .select({ fullName: people.fullName, email: people.email })
    .from(people)
    .where(and(eq(people.shopId, shop.id), eq(people.id, personId)));
  if (!person) throw new Error(`no person ${personId} in ${shop.slug}`);
  const { readActiveStaffRoles } = await import("@/db/accounts/authz");
  const liveRoles = await readActiveStaffRoles(db, shop.id, personId);
  if (!liveRoles && !options.claims?.roles) {
    throw new Error(
      `${person.email} has no active account, so the live gate refuses them: give them a user_accounts row, or pass claims to test that refusal`,
    );
  }
  const claimedShop = options.claims?.shop ?? shop;
  const session = staffSession({
    shopId: claimedShop.id,
    shopSlug: claimedShop.slug,
    personId,
    roles: options.claims?.roles ?? liveRoles ?? [],
    name: person.fullName,
    email: person.email ?? undefined,
  });
  request.session = session;
  return { personId, shop, session };
}

export function signOut(): void {
  request.session = null;
}

async function target(options: SignInOptions): Promise<{ db: AppDb; shop: TestShop }> {
  if (options.db && options.shop) return { db: options.db, shop: options.shop };
  const file = (await import("./db")).theFileContext();
  const shop = options.shop ?? file.shop;
  if (!shop) throw new Error("signInAs needs fileScopedShopContext(), or pass { db, shop }");
  return { db: options.db ?? file.db, shop };
}

export async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Redirected) return error.to;
    throw error;
  }
  throw new Error("returned without redirecting");
}

export async function afterTheSessionGate(change: () => Promise<unknown>): Promise<void> {
  const { auth } = await import("@/db/accounts/auth");
  const { getDb } = await import("@/db/client");
  const authMock = vi.mocked(auth);
  const dbMock = vi.mocked(getDb);
  const realAuth = authMock.getMockImplementation();
  const realDb = dbMock.getMockImplementation();
  if (!realAuth || !realDb)
    throw new Error("afterTheSessionGate needs the harness's auth and getDb");
  let stage: "before" | "gate" | "read" | "changed" = "before";
  authMock.mockImplementation(async () => {
    if (stage === "before") stage = "gate";
    return realAuth();
  });
  dbMock.mockImplementation(async () => {
    if (stage === "read") {
      stage = "changed";
      await change();
    }
    if (stage === "gate") stage = "read";
    return realDb();
  });
  onTestFinished(() => {
    authMock.mockImplementation(realAuth);
    dbMock.mockImplementation(realDb);
  });
}
