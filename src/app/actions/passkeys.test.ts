import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "https://diveday.test" })),
  cookies: vi.fn(async () => ({ set: vi.fn(), delete: vi.fn() })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({ db: "handle" })) }));
vi.mock("@/features/accounts/session", () => ({
  requireStaffSession: vi.fn(async () => ({
    user: {
      shopId: "shop-1",
      shopSlug: "blue-mantis",
      personId: "person-1",
      userAccountId: "account-1",
      sessionId: "session-1",
    },
  })),
}));
vi.mock("@/lib/accounts/pending-sign-in", () => ({
  readPendingHandle: vi.fn(() => "handle"),
  signInOrigins: vi.fn(() => ["https://diveday.test"]),
  trustedSignInOrigin: vi.fn(() => true),
}));
vi.mock("@/lib/accounts/passkeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/accounts/passkeys")>()),
  passkeyRelyingParty: vi.fn(() => ({ id: "diveday.test" })),
  passkeyAssertionSchema: { safeParse: (value: unknown) => ({ success: true, data: value }) },
}));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/rate-limit")>()),
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.9") }));
vi.mock("@/db/accounts/passkeys", () => ({
  beginPasskeyAuthentication: vi.fn(),
  beginPasskeyRegistration: vi.fn(),
  registerAccountPasskey: vi.fn(),
  renameAccountPasskey: vi.fn(async () => true),
  revokeAccountPasskey: vi.fn(async () => true),
  verifyPasskeyStepUp: vi.fn(async () => true),
}));

const { renameAccountPasskey, verifyPasskeyStepUp } = await import("@/db/accounts/passkeys");
const { completePasskeyStepUpAction, renamePasskeyAction } = await import("./passkeys");

const BINDING = { userAccountId: "account-1", accountSessionId: "session-1", shopId: "shop-1" };
const KEY_ID = "44444444-4444-4444-8444-444444444444";

describe("a staff passkey action takes its shop from the session", () => {
  beforeEach(() => {
    vi.mocked(verifyPasskeyStepUp).mockClear();
    vi.mocked(renameAccountPasskey).mockClear();
  });

  it("resumes a step-up on a page of the session's own shop", async () => {
    await expect(
      completePasskeyStepUpAction("money", "/shop/blue-mantis/orders", { id: "assertion" }),
    ).rejects.toThrow("REDIRECT:/shop/blue-mantis/orders");
    expect(vi.mocked(verifyPasskeyStepUp).mock.calls[0]?.[1]).toEqual(BINDING);
  });

  it("refuses a step-up that would resume in another shop", async () => {
    await expect(
      completePasskeyStepUpAction("money", "/shop/red-reef/orders", { id: "assertion" }),
    ).resolves.toBe(false);
    expect(verifyPasskeyStepUp).not.toHaveBeenCalled();
  });

  it("binds a rename to the session's account and refuses an id that is not one", async () => {
    await expect(renamePasskeyAction(KEY_ID, "Desk laptop")).resolves.toBe(true);
    expect(vi.mocked(renameAccountPasskey).mock.calls[0]?.slice(1)).toEqual([
      BINDING,
      KEY_ID,
      "Desk laptop",
    ]);
    await expect(renamePasskeyAction("not-an-id", "Desk laptop")).resolves.toBe(false);
    expect(renameAccountPasskey).toHaveBeenCalledOnce();
  });
});
