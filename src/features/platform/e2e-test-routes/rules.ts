import { timingSafeEqual } from "node:crypto";
import { claudeFixturesArmed } from "@/features/ai/assists";
import { readEnv } from "@/lib/platform/env";
import { runtimeMode } from "@/lib/platform/runtime-mode";

/**
 * Guard for every `/api/test/*` route; both checks required:
 * 1. The env predicate: never with a real database, and opt-in via `DIVEDAY_E2E` outside production.
 * 2. A `DIVEDAY_E2E_SECRET` bearer token, failing closed like `CRON_SECRET` when unset.
 * (1) alone is config drift away from account takeover: the door's `accountToken` fact mints a password-reset token for any account.
 */
export function e2eTestRouteAuthorized(request: Request): boolean {
  // Read before any refusal: reading the request keeps a `GET` route from being prerendered at build time as a 404.
  const provided = Buffer.from(request.headers.get("authorization") ?? "", "utf8");
  if (!runtimeMode().testRoutesOpen) return false;

  const secret = readEnv("DIVEDAY_E2E_SECRET");
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

/** One refusal shape whatever failed, so a real tenant's slug reads like one that does not exist. */
export function testRouteRefused(): Response {
  return Response.json({ error: "not_available" }, { status: 404 });
}

type TestRouteHandler = (request: Request) => Promise<Response>;

const doorMade = new WeakSet<TestRouteHandler>();

export function defineTestRoute(handler: TestRouteHandler): TestRouteHandler {
  const guarded: TestRouteHandler = async (request) =>
    e2eTestRouteAuthorized(request) ? handler(request) : testRouteRefused();
  doorMade.add(guarded);
  return guarded;
}

export function isDoorMadeTestRoute(handler: unknown): boolean {
  return typeof handler === "function" && doorMade.has(handler as TestRouteHandler);
}

export type DemoTenant<Shop> = { ok: true; shop: Shop } | { ok: false; response: Response };

/**
 * A fixture route writes only to a demo tenant. Re-checks `e2eTestRouteAuthorized` before `findShop`, then refuses a missing or non-demo shop.
 * The one exception is a demo shop this server armed through `claudeAssists` (`claudeFixturesArmed`). Sign-in's demo bypass keeps its own gate.
 */
export async function requireDemoTenant<Shop extends { id: string; isDemo: boolean }>(
  request: Request,
  findShop: () => Promise<Shop | null | undefined>,
): Promise<DemoTenant<Shop>> {
  if (!e2eTestRouteAuthorized(request)) return { ok: false, response: testRouteRefused() };
  const shop = await findShop();
  if (!shop) return { ok: false, response: testRouteRefused() };
  if (shop.isDemo !== true && !claudeFixturesArmed(shop.id)) {
    return { ok: false, response: testRouteRefused() };
  }
  return { ok: true, shop };
}

const NON_DEMO_FIXTURES_KEY = Symbol.for("diveday.e2e.nonDemoFixtureShops");

/** On `globalThis`, so every route bundle sees one set. */
function nonDemoFixtures(): Set<string> {
  const holder = globalThis as { [NON_DEMO_FIXTURES_KEY]?: Set<string> };
  holder[NON_DEMO_FIXTURES_KEY] ??= new Set<string>();
  return holder[NON_DEMO_FIXTURES_KEY];
}

/** Only this server's own memory makes a non-demo shop droppable, so no slug can reach a real tenant. `requireDemoTenant` does not accept these. */
export function holdNonDemoFixture(shopId: string): void {
  nonDemoFixtures().add(shopId);
}

export function takeNonDemoFixture(shopId: string): boolean {
  return nonDemoFixtures().delete(shopId);
}
