import { beforeEach, describe, expect, it, vi } from "vitest";
import { demoEntries } from "@/db/schema";
import { resetDemoSchedule } from "@/db/seed";
import { DEMO_SHOP_BRAND } from "@/db/seed/shop-brand";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { QUIET_DEMO_COOKIE, quietDemoToken } from "@/features/demo/quiet-demo-device";
import { ALERT_EMAIL } from "@/lib/platform/platform-mail";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";

const ctx = fileScopedShopContext();

/**
 * **The demo half of the marketing funnel: the event, and the founder's alert** (docs ADR
 * 20260805-demo-try-alerts).
 */

const hoisted = vi.hoisted(() => ({
  afterTasks: [] as Promise<unknown>[],
  signInDiveDayCredentials: vi.fn(async () => ({})),
  signOut: vi.fn(async () => ({})),
  cookies: {} as Record<string, string>,
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/server", () => ({
  after: vi.fn((task: () => unknown) => {
    hoisted.afterTasks.push(Promise.resolve().then(task));
  }),
}));
vi.mock("next/headers", () => nextHeadersStub({ cookies: hoisted.cookies }));
vi.mock("@/db/accounts/auth", () => ({
  auth: vi.fn(),
  getAuth: vi.fn(async () => ({
    api: {
      signInDiveDayCredentials: hoisted.signInDiveDayCredentials,
      signOut: hoisted.signOut,
    },
  })),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.7") }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn(async () => ({ allowed: true })) };
});
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn(async () => {}) }));
vi.mock("@/db/messages/notifications", () => ({
  sendNotification: vi.fn(async () => ({ status: "sent" })),
}));

const { getDb } = await import("@/db/client");
const { checkRateLimit } = await import("@/lib/platform/rate-limit");
const { trackEvent } = await import("@/lib/platform/analytics");
const { sendNotification } = await import("@/db/messages/notifications");
const { enterDemoAction } = await import("./demo");

/** Run the action to its redirect, then drain the work it deferred with `after()`. */
async function enterDemo(form?: FormData): Promise<string> {
  let landing: string;
  try {
    await enterDemoAction(form);
    landing = "";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("REDIRECT:")) throw error;
    landing = message.slice("REDIRECT:".length);
  }
  await Promise.all(hoisted.afterTasks);
  return landing;
}

function demoForm(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

/**
 * Hydrate a database for the tests that actually mint a demo, and only those. Paying for a
 * hydration in those was enough extra load to time this file out when the suite runs it beside the
 * other database-heavy specs.
 */
async function useDb(): Promise<void> {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
}

beforeEach(() => {
  hoisted.afterTasks.length = 0;
  for (const name of Object.keys(hoisted.cookies)) delete hoisted.cookies[name];
  vi.mocked(getDb).mockReset();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
  // `mockReset`, not `mockClear`: several tests below install a rejecting
  // implementation, and clearing only drops the call log — the rejection would
  // leak into every test after it and fail them somewhere unrelated.
  vi.mocked(trackEvent).mockReset();
  vi.mocked(trackEvent).mockResolvedValue(undefined);
  vi.mocked(sendNotification).mockReset();
  vi.mocked(sendNotification).mockResolvedValue({ status: "sent", providerMessageId: "m1" });
  // The diver pick redirects straight to the public schedule and never signs
  // anyone in; the staff picks do, resolving normally on success — the
  // action's own explicit redirect() call is what produces the landing.
  hoisted.signInDiveDayCredentials.mockReset().mockResolvedValue({});
});

describe("enterDemoAction instrumentation", () => {
  it("seeds the visitor’s brand and keeps it through a demo reset", async () => {
    await useDb();
    const landing = await enterDemo();
    const slug = landing.split("/")[2];
    if (!slug) throw new Error("Demo shop slug missing");
    const shop = await getShopBySlug(ctx.db, slug);
    if (!shop) throw new Error("Demo shop missing");
    expect(shop.isDemo).toBe(true);
    expect(shop.logoUrl).toBeTruthy();
    expect(shop.brandHeroImageUrl).toBe(DEMO_SHOP_BRAND.brandHeroImageUrl);
    expect(shop.shopfrontPhotoUrls).toEqual(DEMO_SHOP_BRAND.shopfrontPhotoUrls);
    expect(shop.brandBadges).toEqual(DEMO_SHOP_BRAND.brandBadges);
    await resetDemoSchedule(ctx.db, shop.id, "history");
    const after = await getShopBySlug(ctx.db, slug);
    expect(after?.logoUrl).toBe(shop.logoUrl);
    expect(after?.brandHeroImageUrl).toBe(shop.brandHeroImageUrl);
    expect(after?.shopfrontPhotoUrls).toEqual(shop.shopfrontPhotoUrls);
    expect(after?.brandBadges).toEqual(shop.brandBadges);
  });

  it("fires demo_entered exactly once, with the role and the page that sent them", async () => {
    await useDb();
    await enterDemo(demoForm({ role: "captain", source: "pricing" }));

    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith({
      name: "demo_entered",
      source: "pricing",
      role: "captain",
    });
  });

  it("records one demo entry for the founder digest, with nothing but the tag and role", async () => {
    await useDb();
    await enterDemo(demoForm({ role: "captain", source: "pricing" }));

    const db = await getDb();
    const rows = await db.select().from(demoEntries);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "pricing", role: "captain" });
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["enteredAt", "id", "role", "source"]);
  });

  it("defaults an untagged CTA to the owner view and an unknown source", async () => {
    // The primary CTA sends no picker option and no tag; clamping happens in the action, not the
    // caller, so an unregistered tag can never open its own bucket in the event stream
    // (src/lib/reports/funnel.ts).
    await useDb();
    const landing = await enterDemo(
      demoForm({ source: "not-a-real-page", landing: "../../settings/team" }),
    );

    expect(trackEvent).toHaveBeenCalledWith({
      name: "demo_entered",
      source: "unknown",
      role: "owner",
    });
    expect(landing).toMatch(/^\/shop\/[^/]+$/);
  });

  it("lands the visitor on the page the door was about", async () => {
    // A feature page's door names its own screen, so a reader who came to see
    // the gear register opens the demo on it rather than hunting for it.
    await useDb();
    const landing = await enterDemo(demoForm({ role: "owner", landing: "gear", source: "nav" }));

    expect(landing).toMatch(/^\/shop\/[^/]+\/gear$/);
    expect(hoisted.signInDiveDayCredentials).toHaveBeenCalledTimes(1);
  });

  it("lands a role on Today when its gate refuses the page the form named", async () => {
    // No door ships this pair; only an edited form asks for the release
    // settings as the captain, and Today greets it instead of a refusal.
    await useDb();
    const landing = await enterDemo(
      demoForm({ role: "captain", landing: "waivers", source: "nav" }),
    );

    expect(landing).toMatch(/^\/shop\/[^/]+$/);
  });

  it("alerts the founder once, and carries nothing about the visitor", async () => {
    await useDb();
    const landing = await enterDemo(demoForm({ role: "diver", source: "home-hero" }));

    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [, notification] = vi.mocked(sendNotification).mock.calls[0];
    expect(notification).toMatchObject({
      kind: "operator_alert",
      event: "demo_started",
      to: ALERT_EMAIL,
      role: "diver",
      source: "home-hero",
    });
    // The alert names the very shop the visitor was just sent to.
    expect(landing).toContain((notification as { shopSlug: string }).shopSlug);

    // The security property of this path, pinned as an exact key set rather than a spot check: a
    // future field carrying an IP, a user agent, a referrer, or the generated demo-owner email
    // fails here.
    expect(Object.keys(notification).sort()).toEqual([
      "event",
      "kind",
      "role",
      "shopId",
      "shopSlug",
      "source",
      "to",
    ]);
    const trackedEvent = vi.mocked(trackEvent).mock.calls[0][0];
    expect(Object.keys(trackedEvent).sort()).toEqual(["name", "role", "source"]);
  });

  it("counts nothing when the rate limiter refused the attempt", async () => {
    // The regression this file was written for.
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false } as never);

    expect(await enterDemo(demoForm({ role: "owner", source: "pricing" }))).toBe(
      "/sign-in?error=demo",
    );
    expect(trackEvent).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("stays quiet for a browser the founder marked as his own", async () => {
    // Aaron, 2026-10-06: alert on a new demo shop "unless it's me". His
    // browser carries the cookie /api/demo/quiet leaves behind; his demo still
    // mints and lands exactly as anyone's does, and neither observer hears it.
    await useDb();
    hoisted.cookies[QUIET_DEMO_COOKIE] = quietDemoToken() ?? "";

    const landing = await enterDemo(demoForm({ role: "owner", source: "nav" }));

    expect(landing).toMatch(/^\/shop\/[^/]+$/);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it("still alerts for a cookie this deployment never issued", async () => {
    // Anyone can set a cookie by that name; only the key-derived value counts.
    await useDb();
    hoisted.cookies[QUIET_DEMO_COOKIE] = "1";

    await enterDemo(demoForm({ role: "diver", source: "nav" }));

    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("still lands the visitor in their demo when the alert throws", async () => {
    // Fail-soft is the whole contract: telemetry and alerting observe this
    // flow, they are never part of it.
    await useDb();
    vi.mocked(sendNotification).mockRejectedValue(new Error("SES exploded"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const landing = await enterDemo(demoForm({ role: "diver", source: "home-hero" }));

    expect(landing).toMatch(/^\/s\//);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("still alerts, and still lands the visitor, when telemetry throws", async () => {
    // `trackEvent` swallows its own provider failures in production, so this is the belt-and-braces
    // case — and it is the one that found the bug it now guards: with a single try block around
    // both observers, a throw escaping the analytics seam skipped the founder's mail silently.
    await useDb();
    vi.mocked(trackEvent).mockRejectedValue(new Error("collector down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const landing = await enterDemo(demoForm({ role: "diver", source: "home-hero" }));

    expect(landing).toMatch(/^\/s\//);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

describe("announceDemoEntry failure paths", () => {
  it("is not a server action — it must never become a callable endpoint", async () => {
    // Security review of this change's own diff.
    const serverActionModule = await import("./demo");
    expect(serverActionModule).not.toHaveProperty("announceDemoEntry");
  });

  it("sends no alert for a shop that is no longer there", async () => {
    // The minted shop is reaped after 7 days and can be deleted by the fleet-wide cap at any time;
    // a slug that no longer resolves is a missing alert, never a thrown one.
    await useDb();
    const { announceDemoEntry } = await import("./demo-instrumentation");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      announceDemoEntry({ slug: "never-existed", role: "owner", source: "nav" }),
    ).resolves.toBeUndefined();

    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(sendNotification).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("swallows a database handle that will not open", async () => {
    const { announceDemoEntry } = await import("./demo-instrumentation");
    vi.mocked(getDb).mockRejectedValue(new Error("no database"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      announceDemoEntry({ slug: "blue-mantis", role: "owner", source: "nav" }),
    ).resolves.toBeUndefined();

    expect(sendNotification).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});
