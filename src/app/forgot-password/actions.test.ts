import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountContact } from "@/db/accounts/user-accounts";
import { findActiveAccountByEmail } from "@/db/accounts/user-accounts";
import { getDb } from "@/db/client";
import { RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { after } from "@/test/fake-next-server";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";
import { redirectedTo } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";

vi.mock("@/db/accounts/user-accounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/accounts/user-accounts")>()),
  findActiveAccountByEmail: vi.fn(),
}));

import { requestPasswordReset } from "./actions";

const SENT = "/forgot-password?sent=1";
const account: AccountContact = {
  id: "account-1",
  shopId: "shop-1",
  email: "owner@example.com",
  ownerName: "Dana Reyes",
  shopSlug: "blue-mantis",
  shopName: "Blue Mantis Divers",
  timezone: "America/New_York",
  defaultLocale: "en-US",
};

function ask(email?: string) {
  const form = new FormData();
  if (email !== undefined) form.set("email", email);
  return redirectedTo(() => requestPasswordReset(form));
}

beforeEach(() => {
  vi.stubEnv("APP_HOST", "https://diveday.test");
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.mocked(findActiveAccountByEmail).mockReset().mockResolvedValue(account);
});

describe("requestPasswordReset", () => {
  it("looks the address up in lower case and defers the mail", async () => {
    expect(await ask(" Owner@Example.com ")).toBe(SENT);
    expect(findActiveAccountByEmail).toHaveBeenCalledWith(SENTINEL_DB, "owner@example.com");
    expect(after).toHaveBeenCalledOnce();
  });

  it("answers an unknown address the same way and mails nobody", async () => {
    vi.mocked(findActiveAccountByEmail).mockResolvedValue(null);
    expect(await ask("nobody@example.com")).toBe(SENT);
    expect(after).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "not-an-email"])(
    "answers %s the same way, looking nothing up",
    async (email) => {
      expect(await ask(email)).toBe(SENT);
      expect(findActiveAccountByEmail).not.toHaveBeenCalled();
    },
  );

  it("limits the address and the mailbox, and says nothing about either", async () => {
    refuseRateLimit();
    expect(await ask("Owner@example.com")).toBe(SENT);
    expect(checkRateLimit.mock.calls).toEqual([
      [rateLimitKey("password-reset-ip", CALLER_IP), RATE_LIMITS.passwordResetRequestByIp],
      [
        rateLimitKey("password-reset-email", "owner@example.com"),
        RATE_LIMITS.passwordResetRequestByEmail,
      ],
    ]);
    expect(findActiveAccountByEmail).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });
});
