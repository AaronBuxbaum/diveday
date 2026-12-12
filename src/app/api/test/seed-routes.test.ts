import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The auth gate on every handler under `/api/test/*`, found by walking the
 * route files rather than listed: each must be made by `defineTestRoute`
 * (`src/features/platform/e2e-test-routes/rules.ts`) and must refuse before it
 * reads a body or touches the database, so none of these tests needs a
 * hydrated PGlite.
 *
 * Why it matters most here: the door's `accountToken` fact mints a real, valid
 * password-reset or invite token for any account by email, so a route that
 * answered on a misconfigured deployment would be account takeover
 * (docs/product/archive/specialist-optimization-audit-20260731.md §5).
 */

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/shop-setup/shops", () => ({ getShopBySlug: vi.fn() }));

const { getDb } = await import("@/db/client");
const { getShopBySlug } = await import("@/db/shop-setup/shops");
const shopDoor = await import("./shop/route");
const { knownFactNames, resolveFacts } = await import("@/test/shop-facts/index");
const { isDoorMadeTestRoute } = await import("@/features/platform/e2e-test-routes");

const secret = "e2e-test-secret";

const VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const routeModules = import.meta.glob<Record<string, unknown>>("./**/route.ts");
const handlers = (
  await Promise.all(
    Object.entries(routeModules).map(async ([file, load]) => {
      const module = await load();
      const path = file.slice("./".length, -"/route.ts".length);
      return VERBS.filter((method) => method in module).map((method) => ({
        label: `${method} /api/test/${path}`,
        path,
        method,
        handler: module[method] as (request: Request) => Promise<Response>,
      }));
    }),
  )
).flat();

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("DIVEDAY_E2E_SECRET", secret);
  vi.mocked(getDb).mockReset();
  vi.mocked(getShopBySlug)
    .mockReset()
    .mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("every handler under src/app/api/test", () => {
  it("is found by the walk, the door's own handlers among them", () => {
    expect(handlers.map(({ label }) => label)).toEqual(
      expect.arrayContaining(["POST /api/test/shop", "DELETE /api/test/shop"]),
    );
  });

  it.each(handlers)("$label is made by defineTestRoute", ({ handler }) => {
    expect(isDoorMadeTestRoute(handler)).toBe(true);
  });
});

describe.each(handlers)(
  "$label — auth gate (specialist-optimization-audit-20260731.md §5)",
  ({ path, method, handler }) => {
    function seedRequest(authorization?: string) {
      const headers: Record<string, string> = {};
      if (authorization !== undefined) headers.authorization = authorization;
      return new Request(`http://localhost/api/test/${path}`, { method, headers });
    }

    async function expectRefused(request: Request) {
      const reads = (["json", "text", "formData", "arrayBuffer"] as const).map((read) =>
        vi.spyOn(request, read),
      );
      const response = await handler(request);
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_available" });
      expect(getDb).not.toHaveBeenCalled();
      expect(getShopBySlug).not.toHaveBeenCalled();
    }

    it("404s with a missing Authorization header, even with DIVEDAY_E2E=1 in a production-shaped runtime", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("DIVEDAY_E2E", "1");
      await expectRefused(seedRequest());
    });

    it("404s with the wrong bearer token", async () => {
      await expectRefused(seedRequest("Bearer wrong-secret"));
    });

    it("404s when DIVEDAY_E2E_SECRET isn't configured at all, regardless of the header sent", async () => {
      vi.stubEnv("DIVEDAY_E2E_SECRET", "");
      await expectRefused(seedRequest(`Bearer ${secret}`));
    });

    it("404s whenever a real database is configured, even with the correct secret", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example");
      await expectRefused(seedRequest(`Bearer ${secret}`));
    });

    it("404s in a production runtime that never opted in via DIVEDAY_E2E, even with the correct secret", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("DIVEDAY_E2E", "");
      await expectRefused(seedRequest(`Bearer ${secret}`));
    });
  },
);

/**
 * The door's teardown takes a caller-supplied slug and deletes a whole tenant,
 * so an unguarded copy is the worst of the set, and its refusals of the
 * canonical fixture come before any lookup.
 */
describe("DELETE /api/test/shop", () => {
  function dropRequest(slug: string, authorization?: string) {
    const headers: Record<string, string> = {};
    if (authorization !== undefined) headers.authorization = authorization;
    return new Request(`http://localhost/api/test/shop?slug=${slug}`, {
      method: "DELETE",
      headers,
    });
  }

  it("404s without the bearer token, before any database work", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DIVEDAY_E2E", "1");
    const response = await shopDoor.DELETE(dropRequest("some-shop"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_available" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("refuses the canonical demo shop by slug, past the guard", async () => {
    const response = await shopDoor.DELETE(dropRequest("blue-mantis", `Bearer ${secret}`));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("leaves a real shop it did not make where it is", async () => {
    const deleted: string[] = [];
    vi.mocked(getDb).mockResolvedValue({
      transaction: () => {
        deleted.push("transaction");
        throw new Error("a real shop was about to be dropped");
      },
    } as never);
    vi.mocked(getShopBySlug).mockResolvedValue({ id: "shop-1", isDemo: false } as never);
    const response = await shopDoor.DELETE(dropRequest("a-real-dive-shop", `Bearer ${secret}`));
    expect(await response.json()).toEqual({ ok: true, dropped: false });
    expect(deleted).toEqual([]);
  });
});

/**
 * **The door's slug is the caller's**, and the `isDemo` check is the whole
 * guarantee that a real tenant is never written: it sits after the lookup, so
 * asserting the refusal against a non-demo shop is asserting the thing that
 * keeps a real tenant out, the bearer guard being no help to anyone who has
 * the secret and a slug.
 */
describe("POST /api/test/shop — the caller-supplied slug", () => {
  function connectRequest(body: unknown) {
    return new Request("http://localhost/api/test/shop", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
    });
  }

  it("refuses a malformed slug rather than sanitizing it", async () => {
    const response = await shopDoor.POST(
      connectRequest({ slug: "Not A Slug", facts: ["stripeAccount"] }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    // Refused on its shape, before the slug is ever used to find a tenant.
    expect(getShopBySlug).not.toHaveBeenCalled();
  });

  it("refuses a real shop, however well-formed the slug naming it", async () => {
    vi.mocked(getShopBySlug).mockResolvedValue({ id: "shop-1", isDemo: false } as never);
    const response = await shopDoor.POST(
      connectRequest({ slug: "a-real-dive-shop", facts: ["stripeAccount"] }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_available" });
  });
});

/**
 * **One demo-fixture gate, one refusal**. Every fact, and every
 * route that reads a shop, reaches it through `requireDemoTenant`
 * (`src/features/platform/e2e-test-routes/rules.ts`; `check:e2e-fixtures` refuses one that does
 * not): past the bearer guard, a real shop and a missing one get the same
 * `not_available` 404 the guard itself answers with, so a caller holding the
 * secret cannot tell a real tenant's slug from no shop at all, and nothing is
 * written. A demo shop goes through. Each row is a request that reaches the
 * shop lookup; the door has one per fact in the registry.
 */
type DemoFixtureRoute = {
  slug: string;
  /** What the row is called in the report: the route, or the fact the door was asked for. */
  label?: string;
  method?: "GET";
  query?: string;
  body?: unknown;
};

const SHOP = "a-minted-shop";
const EMAIL = "diver@example.com";

/**
 * Arguments for every fact that takes some, so each one is asked for through
 * the door below. A fact added to the registry with arguments and no row here
 * fails "every fact has a sample", which is the registry's half of this file.
 */
const FACT_SAMPLES: Record<string, Record<string, unknown>> = {
  standingCrewShifts: { title: "Standing Crew fixture" },
  causalRollCallConflict: { role: "diver" },
  operationalTrust: { state: "capacity" },
  executedDepth: { unit: "feet", meters: 18.4404 },
  evening: { heads: "closed" },
  departTrip: { tripId: "trip-1", minutesAgo: 90 },
  boatOnTheWater: { state: "outstanding" },
  offSeason: { opensInDays: 45 },
  pinAddedDate: { fullName: "Dana Diver" },
  returningDiver: { email: EMAIL },
  lastMinuteInterest: { fullName: "Uma", email: EMAIL },
  bookingCheckout: { email: EMAIL },
  openPackageInvoice: { email: EMAIL },
  bookingHandoff: { email: EMAIL },
  accountToken: { email: EMAIL, purpose: "invite" },
  demoPreview: { shopName: "Reef Line Divers" },
  groupListScene: { leaderEmail: EMAIL, daysOut: 10 },
  groupListLinks: { leaderEmail: EMAIL },
  diverSignIn: { email: EMAIL },
  courtesyEmailUnsubscribe: { email: EMAIL },
  interestUnsubscribe: { email: EMAIL },
  visualLink: { family: "digest" },
  waiverRequestLink: { bookingId: "00000000-0000-4000-8000-000000000001" },
  claudeAssists: { review: true },
  takeMoneyIn: { currency: "eur" },
};

function factRequest(name: string) {
  const args = FACT_SAMPLES[name];
  return args ? { name, ...args } : name;
}

describe("the fact registry", () => {
  it("has a sample for every fact, so each is asked for at the gate below", () => {
    const refused = knownFactNames().filter((name) => {
      const resolved = resolveFacts([factRequest(name)]);
      return !resolved.ok;
    });
    expect(refused).toEqual([]);
  });
});

const demoFixtureRoutes: DemoFixtureRoute[] = [
  { slug: "crew-notices", body: { shopSlug: SHOP, personName: "Dana Deck" } },
  { slug: "demo-recap-trip", method: "GET" },
  {
    slug: "inbound-message",
    body: { shopSlug: SHOP, from: EMAIL, channel: "email", body: "C" },
  },
  { slug: "shop", label: "shop (canonical)", body: {} },
  ...knownFactNames().map((name) => ({
    slug: "shop",
    label: `shop: ${name}`,
    body: { slug: SHOP, facts: [factRequest(name)] },
  })),
];

describe.each(demoFixtureRoutes.map((route) => ({ ...route, label: route.label ?? route.slug })))(
  "/api/test/$label — demo tenants only, one refusal (issue #2751)",
  ({ slug, method, query, body }) => {
    /**
     * A database that records every method a route touches and then throws:
     * a refusal must touch none of them, and a demo shop's request reaching
     * one is the proof it went past the gate.
     */
    const touched: string[] = [];
    const recordingDb = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") return undefined;
          return () => {
            touched.push(String(property));
            throw new Error(`stub database: ${String(property)}`);
          };
        },
      },
    );

    beforeEach(() => {
      touched.length = 0;
      vi.mocked(getDb).mockResolvedValue(recordingDb as never);
    });

    async function call(): Promise<Response | "threw"> {
      const module = (await import(`./${slug}/route`)) as Record<
        string,
        (request: Request) => Promise<Response>
      >;
      const handler = module[method ?? "POST"];
      if (!handler) throw new Error(`${slug} exports no ${method ?? "POST"} handler`);
      const request = new Request(`http://localhost/api/test/${slug}${query ?? ""}`, {
        method: method ?? "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return handler(request).catch(() => "threw" as const);
    }

    async function expectOneRefusal(response: Response | "threw") {
      expect(getShopBySlug).toHaveBeenCalled();
      expect(response).not.toBe("threw");
      if (response === "threw") return;
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_available" });
      expect(touched).toEqual([]);
    }

    it("refuses a real shop, and writes nothing", async () => {
      vi.mocked(getShopBySlug).mockResolvedValue({ id: "shop-1", isDemo: false } as never);
      await expectOneRefusal(await call());
    });

    it("refuses a shop that does not exist, in the same words", async () => {
      await expectOneRefusal(await call());
    });

    it("lets a demo shop through", async () => {
      vi.mocked(getShopBySlug).mockResolvedValue({
        id: "shop-1",
        slug: SHOP,
        name: "Minted",
        timezone: "America/New_York",
        isDemo: true,
      } as never);
      const response = await call();
      if (response !== "threw") {
        expect(
          response.status === 404 && (await response.clone().json()).error === "not_available",
        ).toBe(false);
      }
      expect(touched.length > 0 || response !== "threw").toBe(true);
    });
  },
);
