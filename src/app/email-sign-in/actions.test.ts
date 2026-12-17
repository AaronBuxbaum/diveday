import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirectedTo } from "@/test/harness";

const edge = vi.hoisted(() => ({
  after: vi.fn(),
  limit: vi.fn(async () => ({ allowed: true })),
  signInDiveDayMagicLink: vi.fn(async (_input: unknown) => ({
    pending: false,
    shopSlug: "blue-mantis",
  })),
}));
vi.mock("next/server", () => ({ after: edge.after }));
vi.mock("@/db/accounts/auth", () => ({ getAuth: async () => ({ api: edge }) }));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: async () => "127.0.0.1" }));
vi.mock("@/lib/platform/rate-limit", async (original) => ({
  ...(await original<object>()),
  checkRateLimit: edge.limit,
}));
const { requestMagicSignIn, redeemMagicSignIn } = await import("./actions");
function form(fields: Record<string, string>) {
  const result = new FormData();
  for (const [key, value] of Object.entries(fields)) result.set(key, value);
  return result;
}
beforeEach(() => {
  edge.after.mockReset();
  edge.limit.mockReset().mockResolvedValue({ allowed: true });
  edge.signInDiveDayMagicLink
    .mockReset()
    .mockResolvedValue({ pending: false, shopSlug: "blue-mantis" });
});
describe("email sign-in actions", () => {
  it.each(["known@example.com", "unknown@example.com", "not-an-email"])(
    "gives %s the same generic response without synchronous delivery",
    async (email) => {
      expect(await redirectedTo(() => requestMagicSignIn(form({ email })))).toBe(
        "/email-sign-in?sent=1",
      );
      // No callback is executed: account lookup, mint and delivery are strictly deferred.
      expect(edge.after).toHaveBeenCalledTimes(email.includes("@") ? 1 : 0);
    },
  );
  it("rate limits both dimensions and schedules no delivery when refused", async () => {
    edge.limit.mockResolvedValue({ allowed: false });
    expect(await redirectedTo(() => requestMagicSignIn(form({ email: "owner@example.com" })))).toBe(
      "/email-sign-in?sent=1",
    );
    expect(edge.limit).toHaveBeenCalledTimes(2);
    expect(edge.after).not.toHaveBeenCalled();
  });
  it("uses only the server-derived shop destination", async () => {
    expect(
      await redirectedTo(() =>
        redeemMagicSignIn(form({ token: "token", callbackUrl: "https://attacker.example" })),
      ),
    ).toBe("/shop/blue-mantis");
    expect(edge.signInDiveDayMagicLink).toHaveBeenCalledWith(
      expect.objectContaining({ body: { token: "token" } }),
    );
  });
  it("continues into the existing second-factor screen", async () => {
    edge.signInDiveDayMagicLink.mockResolvedValue({ pending: true, shopSlug: "blue-mantis" });
    expect(await redirectedTo(() => redeemMagicSignIn(form({ token: "token" })))).toBe(
      "/sign-in?error=two-factor",
    );
  });
  it("gives every refused token the same error", async () => {
    edge.signInDiveDayMagicLink.mockRejectedValue(new APIError("UNAUTHORIZED"));
    expect(await redirectedTo(() => redeemMagicSignIn(form({ token: "token" })))).toBe(
      "/email-sign-in?error=1",
    );
  });
});
