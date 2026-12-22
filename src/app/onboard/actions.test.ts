import { beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "@/test/harness-state";
import { unreachableDb } from "@/test/staff-session";
import "@/test/fake-next-server";
import { type AppDb, getDb } from "@/db/client";
import { authApi } from "@/test/fake-sign-in";
import "@/test/harness";

/**
 * **The reserved demo namespace is an invariant of the write path**
 * (security review finding; ADR 20260803-demo-bypass-containment, amended).
 *
 * `onboardAction` and `inviteStaffMember` are the only two non-test writers of
 * `user_accounts.email` for a *real* shop. The demo sign-in bypass's third
 * condition — "the account's email sits in `*.demo.invalid`" — held because
 * both of them mail the address and `.invalid` never resolves, so nobody
 * *would* use one. That is an emergent property, and it left one combination
 * open: a tenant that already holds an account in the namespace and then has
 * `is_demo` flipped, at which point `DEMO_BYPASS_PASSWORD` opens a real shop.
 *
 * This file pins the onboarding half. The refusal lands before any database
 * handle is taken at all, which is what `getDb` never being called asserts.
 */

// The first day the form's two optional fields describe.
vi.mock("@/features/shop-setup/first-day/store", () => ({ createFirstDay: vi.fn() }));

import { eq } from "drizzle-orm";
import { peopleWithRemoved, shops, userAccounts } from "@/db/schema";
import { recordSetupRequest } from "@/features/reports/funnel";
import { createFirstDay } from "@/features/shop-setup/first-day/store";
import { issueSetupLink } from "@/features/shop-setup/setup-links";
import {
  checkRateLimit,
  RATE_LIMIT_MESSAGE,
  RATE_LIMITS,
  rateLimitKey,
} from "@/lib/platform/rate-limit";
import { SETUP_LINK_COOKIE } from "@/lib/shop-setup/setup-links";
import { unseededTestDb } from "@/test/db";
import { refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";
import { onboardAction } from "./actions";

/**
 * Shaped like a minted token (43 base64url characters), so the action judges it as a link and gets
 * as far as the refusal each case is about.
 */
const SHAPED_TOKEN = "A".repeat(43);

function onboardForm(ownerEmail: string, setupToken = SHAPED_TOKEN): FormData {
  const form = new FormData();
  form.set("setup", setupToken);
  form.set("shopName", "Reef Runners");
  form.set("shopSlug", "reef-runners");
  form.set("timezone", "America/New_York");
  form.set("ownerName", "Marisol Vega");
  form.set("ownerEmail", ownerEmail);
  form.set("ownerPassword", "a-long-enough-password");
  return form;
}

/** The `?error=` code the action bounced back to the form with. */
async function submittedError(ownerEmail: string): Promise<string> {
  try {
    await onboardAction(onboardForm(ownerEmail));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const match = message.match(/^REDIRECT:\/onboard\?(.*)$/);
    if (!match) throw error;
    return new URLSearchParams(match[1]).get("error") ?? "";
  }
  throw new Error("expected onboardAction to redirect");
}

beforeEach(() => {
  vi.mocked(getDb)
    .mockReset()
    .mockResolvedValue(unreachableDb<AppDb>("no database is wired up here"));
  // The pass-through cases below deliberately reach a db handle that isn't there and bounce with
  // `create_failed`; that is the assertion, and its logged stack is noise.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/** **No link, no shop** (ADR 20261009-single-use-setup-links). */
describe("onboardAction without a setup link", () => {
  async function redirectTarget(form: FormData): Promise<string> {
    try {
      await onboardAction(form);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
      throw error;
    }
    throw new Error("expected onboardAction to redirect");
  }

  it.each([
    ["no link at all", null],
    ["an empty value", ""],
    ["the retired standing key", "diveday-dev-setup-key-not-for-production"],
    ["a token one character short", SHAPED_TOKEN.slice(0, -1)],
    ["a token with a header break in it", `${SHAPED_TOKEN.slice(0, -2)}\r\n`],
  ])("sends %s back to the closed door without touching the database", async (_, key) => {
    const form = onboardForm("owner@no-key.example");
    if (key === null) form.delete("setup");
    else form.set("setup", key);
    expect(await redirectTarget(form)).toBe("/onboard");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("does not echo a value that is not a token when the rate limit bounces the request", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, retryAfterMs: 1000 });
    const form = onboardForm("owner@no-key.example");
    form.set("setup", "attacker-chosen-value");
    expect(await redirectTarget(form)).toBe("/onboard");
  });

  it("sends a throttled address back to its form, reading no database", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, retryAfterMs: 1000 });
    expect(await submittedError("owner@throttled.example")).toBe("rate_limited");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("spends one of the hour's tries on a form with no link", async () => {
    const form = onboardForm("owner@no-key.example");
    form.delete("setup");
    await redirectTarget(form);
    expect(checkRateLimit).toHaveBeenCalledOnce();
  });

  /**
   * A token in a `Location:` header is a token in every request log, proxy log and history entry
   * the bounce passes through, and an address is personal data in the same places. So the bounce
   * carries neither: the token rides an HttpOnly cookie scoped to `/onboard`, and the page reads it
   * from there (security review of ADR 20261009-single-use-setup-links).
   */
  it("carries a token back on a bounce in a cookie, never in the URL", async () => {
    const target = await redirectTarget(onboardForm("owner@demo.invalid"));
    const params = new URLSearchParams(target.split("?")[1]);
    expect(params.get("error")).toBe("email_reserved");
    expect(target).not.toContain(SHAPED_TOKEN);
    expect(params.has("setup")).toBe(false);
    expect(params.has("ownerEmail")).toBe(false);
    expect(params.get("ownerName")).toBe("Marisol Vega");

    const jar = request.cookies;
    expect(jar.get(SETUP_LINK_COOKIE)?.value).toBe(SHAPED_TOKEN);
    expect(jar.options[SETUP_LINK_COOKIE]).toMatchObject({
      httpOnly: true,
      sameSite: "strict",
      path: "/onboard",
    });
  });

  it("creates nothing for a well-shaped token that was never minted", async () => {
    const db = await unseededTestDb();
    vi.mocked(getDb).mockResolvedValue(db);
    const target = await redirectTarget(onboardForm("owner@unminted.example"));
    expect(new URLSearchParams(target.split("?")[1]).get("error")).toBe("setup_link_closed");
    expect(await db.select().from(shops)).toEqual([]);
    expect(await db.select().from(userAccounts)).toEqual([]);
  });
});

describe("onboardAction over the sign-up rate limit", () => {
  it("bounces a submission that has a link, before it touches the database", async () => {
    refuseRateLimit();
    expect(await submittedError("owner@over-limit.example")).toBe(RATE_LIMIT_MESSAGE);
    expect(checkRateLimit).toHaveBeenCalledWith(
      rateLimitKey("onboard", CALLER_IP),
      RATE_LIMITS.onboard,
    );
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("onboardAction and the reserved demo namespace", () => {
  it.each([
    "owner@demo.invalid",
    "owner@coral-cove-divers-a1b2c3.demo.invalid",
    "Owner@Demo.Invalid",
  ])("refuses %s without touching the database", async (email) => {
    expect(await submittedError(email)).toBe("email_reserved");
    expect(getDb).not.toHaveBeenCalled();
  });

  /** Anchored, so a lookalike registrable domain is an ordinary sign-up. */
  it.each(["owner@notdemo.invalid", "owner@demo.invalid.example.com"])(
    "lets %s through to the real onboarding path",
    async (email) => {
      // `create_failed` is what reaching the (unstubbed) transaction looks like — proof the guard
      // let this address past, without standing a whole database up for a namespace test.
      expect(await submittedError(email)).toBe("create_failed");
      expect(getDb).toHaveBeenCalled();
    },
  );
});

/**
 * **The first day is never load-bearing.** `createFirstDay` runs after the shop, the owner and the
 * account are already committed, and it writes two rows a shop could add by hand in half a minute:
 * a hull and a departure.
 */
describe("onboardAction when the first departure cannot be written", () => {
  it("keeps the shop, the owner and the account, and still lands them in it", async () => {
    const db = await unseededTestDb();
    vi.mocked(getDb).mockResolvedValue(db);
    vi.mocked(createFirstDay).mockRejectedValue(new Error("the boat register said no"));
    const request = await recordSetupRequest(db, {
      shopName: "Reef Runners",
      region: "Key Largo",
      currentSystem: "paper",
      contactName: "Marisol Vega",
      email: "owner@first-day-fails.example",
      phone: null,
      source: "pricing",
      locale: "en-US",
    });
    const { token } = await issueSetupLink(db, { setupRequestId: request.id });

    const form = onboardForm("owner@first-day-fails.example", token);
    form.set("shopSlug", "first-day-fails");
    form.set("boat", "Reef Runner");
    form.set("departure", "07:30");

    // The action's happy path ends in a redirect, which the mock throws.
    await expect(onboardAction(form)).rejects.toThrow("REDIRECT:/shop/first-day-fails");

    // It was reached, and it did fail — otherwise this asserts nothing.
    expect(createFirstDay).toHaveBeenCalled();

    const [shop] = await db.select().from(shops).where(eq(shops.slug, "first-day-fails"));
    expect(shop?.name).toBe("Reef Runners");
    const [owner] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "owner@first-day-fails.example"));
    expect(owner?.fullName).toBe("Marisol Vega");
    const [account] = await db
      .select()
      .from(userAccounts)
      .where(eq(userAccounts.email, "owner@first-day-fails.example"));
    expect(account?.personId).toBe(owner?.id);
    // And they are signed in, which is the last thing the action does.
    expect(authApi.signInDiveDayCredentials).toHaveBeenCalled();
  });
});
