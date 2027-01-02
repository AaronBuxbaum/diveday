import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { REFUSED_SHOP_SLUG_HEADER, REQUEST_PATH_HEADER } from "@/lib/public-site/embed-routes";
import type { proxy } from "@/proxy";
import { fileScopedShopContext } from "@/test/db";
import { TEST_FROZEN_CLOCK } from "@/test/frozen-clock";
import "@/test/harness";
import { record } from "@/test/narrow";
import type { PublicRouteQuery } from "./features/public-site/public-route-shape";
import { request, run } from "./proxy.test-support";

fileScopedShopContext();

const existence = vi.hoisted(
  (): {
    answer: boolean;
    throws: boolean;
    throwsWith: Error | null;
    asked: PublicRouteQuery[];
    liveShops: Set<string> | null;
    hiddenCourses: Set<string> | null;
  } => ({
    answer: true,
    throws: false,
    throwsWith: null,
    asked: [],
    liveShops: null,
    hiddenCourses: null,
  }),
);

const preview = vi.hoisted(() => ({ throws: false }));

vi.mock("./features/training/course-preview-gate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./features/training/course-preview-gate")>();
  return {
    ...actual,
    coursePreviewIsValid: (...args: Parameters<typeof actual.coursePreviewIsValid>) => {
      if (preview.throws) throw new Error("verifier raised");
      return actual.coursePreviewIsValid(...args);
    },
  };
});

vi.mock("./features/public-site/public-route-existence", () => ({
  rememberedPublicRouteLookup: async (shape: PublicRouteQuery, open: () => Promise<unknown>) => {
    await open();
    existence.asked.push(shape);
    if (existence.throws) throw existence.throwsWith ?? new Error("database unavailable");
    const shopExists = existence.liveShops
      ? existence.liveShops.has(shape.shopSlug)
      : existence.answer;
    if (shape.kind === "malformed") return { exists: false, shopExists, hidden: false };
    const hidden =
      shape.kind === "course" && (existence.hiddenCourses?.has(shape.courseSlug) ?? false);
    return { exists: shopExists && existence.answer, shopExists, hidden };
  },
}));

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: () => "mock-session-token",
  getCookieCache: async () => ({
    session: {
      personId: "person-1",
      shopId: "shop-1",
      shopSlug: "blue-mantis",
      roles: ["owner"],
    },
  }),
}));

/**
 * The proxy with the refused-statement damper's module state reset.
 *
 * `reportRefusedQuery` keeps its last-reported instant and swallowed count in
 * module scope — that is what makes the bound per instance — so a test that
 * expects the first line of a fresh instance has to say so, or it passes or
 * fails on file order. The `vi.hoisted` `existence` stub survives
 * `vi.resetModules()`, which is what makes this safe (`src/lib/platform/rate-limit.test.ts`
 * leans on the same thing).
 */
async function freshProxy(): Promise<typeof proxy> {
  vi.resetModules();
  return (await import("@/proxy")).proxy;
}

async function runOn(fresh: typeof proxy, req: NextRequest): Promise<Response> {
  const res = await fresh(req, {});
  if (!res) throw new Error("proxy returned no response");
  return res;
}

describe("the public namespace's edge refusal", () => {
  const TRIP_ID = "11111111-2222-4333-8444-555555555555";

  beforeEach(() => {
    existence.answer = true;
    existence.throws = false;
    existence.throwsWith = null;
    existence.asked = [];
    existence.liveShops = null;
    existence.hiddenCourses = null;
  });

  /**
   * A slug Postgres refuses: SQLSTATE 22021, wrapped by drizzle as a client with
   * `paramsInErrors` hands it over — the SQL and the bound parameters verbatim,
   * which is the caller's own string and must never reach a log line.
   */
  function refuseWithSqlState(): void {
    const driver = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), {
      code: "22021",
    });
    existence.throws = true;
    existence.throwsWith = new Error(
      'Failed query: select "id" from "shops" where "shops"."slug" = $1\nparams: probe-slug,1',
      { cause: driver },
    );
  }

  function rewriteTarget(res: Response): string | null {
    const value = res.headers.get("x-middleware-rewrite");
    return value ? new URL(value).pathname : null;
  }

  /**
   * Every structured line `log()` wrote while `act` ran, parsed back.
   *
   * `src/lib/platform/log.ts` writes over `console.error`/`console.warn`, so this reads
   * what a log drain would receive — which is the point of the assertions
   * below: what is *absent* from the shipped line matters as much as what is
   * in it.
   */
  async function logged(act: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
    const lines: Record<string, unknown>[] = [];
    const capture = (line: unknown) => {
      if (typeof line !== "string") return;
      try {
        lines.push(record(JSON.parse(line)));
      } catch {
        // Not a structured line; nothing under test writes one.
      }
    };
    const spies = (["error", "warn"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(capture),
    );
    try {
      await act();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines;
  }

  it("rewrites a URL that names nothing to Next's own not-found entry", async () => {
    // `/_not-found` is the one destination whose status is set before anything
    // renders (base-server.js), which is the whole reason this refusal lives
    // above the streaming boundary rather than in the page.
    existence.answer = false;
    const res = await run(request("/s/no-such-shop"));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  it("stamps the original path on the refusal, so the shop's own 404 still knows where it was going", async () => {
    // Issue #765: `not-found.tsx` is handed no props at all and reads
    // REQUEST_PATH_HEADER to offer that shop's schedule. A refusal that
    // stamped the rewritten path would strand the diver.
    existence.answer = false;
    const res = await run(request(`/s/blue-mantis/trips/${TRIP_ID}`));
    expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe(
      `/s/blue-mantis/trips/${TRIP_ID}`,
    );
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
  });

  it("leaves a URL that names something completely alone", async () => {
    const res = await run(request("/s/blue-mantis/sites/molasses-reef"));
    expect(rewriteTarget(res)).toBeNull();
    expect(existence.asked).toEqual([
      { kind: "site", shopSlug: "blue-mantis", siteSlug: "molasses-reef" },
    ]);
  });

  it("refuses a segment that could never name a row, live shop or not", async () => {
    // The shop exists; the id is not a uuid. `uuidParam` is the page's own
    // check, so this is the edge applying it a layer earlier rather than a
    // second opinion about what a trip id may look like.
    const res = await run(request("/s/blue-mantis/trips/not-a-uuid"));
    expect(rewriteTarget(res)).toBe("/_not-found");
    // One question. The shape needs no resource query, and the shop probe that
    // decides whose 404 the diver is about to read comes back on
    // the same answer — it used to be a second call from this file.
    expect(existence.asked).toEqual([{ kind: "malformed", shopSlug: "blue-mantis" }]);
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("blue-mantis");
  });

  it("never refuses anything but a GET or a HEAD", async () => {
    // A Server Action posts to the route it sits on. A booking that landed on
    // a 404 instead of the page would be a lost sale.
    existence.answer = false;
    const res = await run(
      new NextRequest("http://127.0.0.1/s/blue-mantis/register", { method: "POST" }),
    );
    expect(rewriteTarget(res)).toBeNull();
    expect(existence.asked).toEqual([]);
  });

  it("asks nothing about a path outside the diver-facing namespace", async () => {
    for (const path of ["/shop/blue-mantis/divers", "/api/cron/retention", "/sign-in", "/"]) {
      await run(request(path));
    }
    expect(existence.asked).toEqual([]);
  });

  /**
   * The dynamic route outside `/s/**`. It answered 200
   * with a not-found page for six weeks after this refusal shipped, because a
   * pathname `publicRouteShape` has no opinion about is passed through
   * untouched — silence by construction, which is why
   * `src/app/edge-refusal-coverage.test.ts` now reads the route tree.
   */
  it("refuses an unregistered incumbent without opening a database", async () => {
    // `MIGRATION_GUIDE_SLUGS` is a closed list this repository holds, so the
    // pure half settles it. `asked` staying empty is the assertion: a crawler
    // probing these must not be able to make a cold instance open a connection
    // it has no question for.
    existence.answer = true;
    const res = await run(request("/switching/checkfront"));
    expect(rewriteTarget(res)).toBe("/_not-found");
    // No shop over it — the guides are DiveDay's own pages, so the refusal is
    // DiveDay's own and issue #765's frame does not apply.
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(existence.asked).toEqual([]);
  });

  it("leaves a registered guide and the spreadsheet page alone", async () => {
    // The direction that costs an outage rather than crawl budget. The
    // spreadsheet guide is the sharp one: a live page whose slug is
    // deliberately not an incumbent, so a `[competitor]`-shaped judgement of
    // its path would 404 it.
    existence.answer = false;
    for (const path of ["/switching/eve", "/switching/spreadsheet", "/switching"]) {
      expect(rewriteTarget(await run(request(path))), path).toBeNull();
    }
    expect(existence.asked).toEqual([]);
  });

  it("names the shop when the shop is alive and only the thing under it is gone", async () => {
    // Issue #765's whole rule, and the half a diver actually sees: a link that
    // outlived its departure lands on that shop's own refusal, framed by that
    // shop's chrome, with its board as the way onward. `/_not-found` renders
    // under the *root* layout, so this header is the only thing telling it
    // whose page to be.
    existence.answer = false;
    existence.liveShops = new Set(["blue-mantis"]);
    const res = await run(request(`/s/blue-mantis/trips/${TRIP_ID}`));
    expect(rewriteTarget(res)).toBe("/_not-found");
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("blue-mantis");
    // And the frame costs no question of its own. This used to ask the shop
    // again, so a dead link under a live shop — the one URL nobody legitimate
    // requests — was the most expensive request in the public namespace.
    expect(existence.asked).toEqual([{ kind: "trip", shopSlug: "blue-mantis", tripId: TRIP_ID }]);
  });

  it("frames a segment no shop could have minted as that shop's own refusal", async () => {
    // A live shop with an unmintable segment under it is still a diver at that
    // shop, not a stranger at DiveDay's door — so the malformed shape carries
    // the shop it sat under, and the claim is read off that.
    existence.answer = false;
    existence.liveShops = new Set(["blue-mantis"]);
    const res = await run(request("/s/blue-mantis/sites/Molasses%20Reef"));
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("blue-mantis");
  });

  it("frames the refusal for a shop whose slug is legal but unusual", async () => {
    // Sign-up sells `[a-z0-9-]+`, so `blue--mantis` is somebody's storefront.
    // The claim used to be re-parsed out of the pathname and held to a
    // narrower matcher, which returned null here — and a dead link under a
    // real shop was answered by DiveDay's *sales* 404 with a trial button,
    // which is the regression issue #765 exists to prevent. The slug now comes
    // off the shape the lookup already used.
    existence.answer = false;
    existence.liveShops = new Set(["blue--mantis"]);
    const res = await run(request(`/s/blue--mantis/trips/${TRIP_ID}`));
    expect(rewriteTarget(res)).toBe("/_not-found");
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe(
      "blue--mantis",
    );
  });

  it("frames the refusal for a live shop reached through a percent-escape", async () => {
    // `/s/blue%2Dmantis` is the same shop the page would have rendered, and
    // the shape decodes it before the lookup. The old second parse read the
    // raw pathname, so this lost the frame too.
    existence.answer = false;
    existence.liveShops = new Set(["blue-mantis"]);
    const res = await run(request(`/s/blue%2Dmantis/trips/${TRIP_ID}`));
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("blue-mantis");
  });

  it("names no shop when the shop is the part that is missing", async () => {
    // Offering the board of a shop that does not exist would hand the diver a
    // second 404. The bare storefront answers this without a second question:
    // the shape it was refused on *is* the shop.
    existence.answer = false;
    existence.liveShops = new Set();
    const bare = await run(request("/s/no-such-shop"));
    expect(bare.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("");
    expect(existence.asked).toEqual([{ kind: "shop", shopSlug: "no-such-shop" }]);

    existence.asked = [];
    const deeper = await run(request(`/s/no-such-shop/trips/${TRIP_ID}`));
    expect(deeper.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("");
  });

  it("overwrites a client-supplied copy of the refused-shop header", async () => {
    // Same rule as the two trusted headers above: a live page must never carry
    // a value a client sent, or a visitor could dress DiveDay's 404 — or any
    // page that reads it later — as a shop of their choosing.
    const live = await run(
      request("/s/blue-mantis", { [REFUSED_SHOP_SLUG_HEADER]: "somebody-elses-shop" }),
    );
    expect(live.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("");

    existence.answer = false;
    existence.liveShops = new Set(["blue-mantis"]);
    const refused = await run(
      request(`/s/blue-mantis/trips/${TRIP_ID}`, {
        [REFUSED_SHOP_SLUG_HEADER]: "somebody-elses-shop",
      }),
    );
    expect(refused.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe(
      "blue-mantis",
    );
  });

  it("carries the refusal's own facts through the second pass, and asks nothing on it", async () => {
    // On a server started on 127.0.0.1 (every e2e server) Next hands the
    // rewrite back to the same server as a new request, so `proxy` runs again
    // with `/_not-found` as its own pathname ("Whether the proxy runs twice" in
    // `src/proxy.ts`). Recomputing there blanked both headers — the path came
    // back as the literal `/_not-found` and the shop came back empty — which is
    // a shop-framed 404 quietly reverting to DiveDay's sales-page one. Verified
    // against a real build before it was fixed; this is the regression guard.
    const res = await run(
      request("/_not-found", {
        [REQUEST_PATH_HEADER]: `/s/blue-mantis/trips/${TRIP_ID}`,
        [REFUSED_SHOP_SLUG_HEADER]: "blue-mantis",
      }),
    );
    expect(rewriteTarget(res)).toBeNull();
    expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe(
      `/s/blue-mantis/trips/${TRIP_ID}`,
    );
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("blue-mantis");
    // The first pass did the lookups; a second round of them would be paid on
    // every 404 in the app for an answer already in hand.
    expect(existence.asked).toEqual([]);
  });

  it("carries a refused-shop claim a non-browser client made for itself, bounded rather than blanked", async () => {
    // `/_not-found` is inside the matcher, so `curl` sends both headers
    // straight at it and gets the frame it named. Blanking them on a direct
    // hit is not available as a fix: the pass above *is* a direct hit and
    // indistinguishable from one, and blanking there is issue #765 again. The
    // residual is bounded rather than removed, and these are the bounds — the
    // forger is the only reader of the page they forged, nothing is looked up
    // on their behalf, and `no-store` keeps a shared cache from handing it to
    // anybody else. `src/app/not-found.tsx` holds the value to the slug
    // charset, so the frame it can name is a real shop's public chrome or
    // nothing at all.
    const res = await run(
      request("/_not-found", {
        [REQUEST_PATH_HEADER]: "/s/somebody-elses-shop/trips/nope",
        [REFUSED_SHOP_SLUG_HEADER]: "somebody-elses-shop",
      }),
    );
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe(
      "somebody-elses-shop",
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(existence.asked).toEqual([]);
  });

  it("carries nothing into a bare /_not-found render", async () => {
    // A request for `/_not-found` by name reaches this route without a refusal
    // in front of it. Nothing to carry, and the headers say so rather than
    // keeping whatever was last there.
    const res = await run(request("/_not-found"));
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe("");
    expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe("/_not-found");
  });

  it("tells every cache never to keep the refusal", async () => {
    // The rewrite keeps the original URL, so a cached negative answer is
    // pinned to the path a diver typed — and a shop slug probed an hour before
    // onboarding finishes, or a course slug probed before the shop publishes
    // it, would keep answering 404 after the row exists. The refusal carries
    // the directive itself rather than inheriting whatever `/_not-found`
    // happens to emit.
    existence.answer = false;
    const res = await run(request("/s/no-such-shop"));
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("puts back the no-store the availability document loses on this path", async () => {
    // `/s/<shop>/availability.json` answers its own 404 `no-store` on purpose
    // (its route handler says so). For a shop that does not exist the edge
    // refuses first and that handler never runs, so the one route in the
    // namespace with a stated caching intent would silently lose it.
    existence.answer = false;
    const res = await run(request("/s/no-such-shop/availability.json"));
    expect(rewriteTarget(res)).toBe("/_not-found");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps the refusal uncacheable on the second pass, and on a bare not-found render", async () => {
    // Next routes the rewrite from the top, so `proxy` is re-entered with
    // `/_not-found` and no refusal in hand. Whichever pass's headers reach the
    // wire, the answer is the same.
    const second = await run(
      request("/_not-found", { [REQUEST_PATH_HEADER]: "/s/blue-mantis/courses/nope" }),
    );
    expect(second.headers.get("cache-control")).toBe("no-store");
    expect((await run(request("/_not-found"))).headers.get("cache-control")).toBe("no-store");
  });

  it("says nothing about caching a page that is really there", async () => {
    // Scoped to the refusal: a live storefront's caching is the app's to
    // decide, and an edge `no-store` on it would take every public page off
    // every cache at once.
    expect((await run(request("/s/blue-mantis"))).headers.get("cache-control")).toBeNull();
  });

  it("leaves the referral cookie's stronger directive alone", async () => {
    // A dead partner link is both a refusal and a mint. `private, no-store`
    // already forbids every cache the refusal cares about and says one more
    // true thing about the Set-Cookie, so the refusal is stamped before the
    // cookie rather than after it.
    existence.answer = false;
    const res = await run(
      request("/s/no-such-shop?utm_source=partner&utm_campaign=coral-sands", {
        "sec-fetch-dest": "document",
        "sec-fetch-mode": "navigate",
      }),
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("does not refuse when the lookup itself fails", async () => {
    // A 404 fired by a database outage would take every live shop off the
    // internet to fix a soft 404 on dead links.
    existence.throws = true;
    const res = await run(request("/s/blue-mantis"));
    expect(rewriteTarget(res)).toBeNull();
  });

  it("logs an unreachable database at the code the alarm counts", async () => {
    // Failing open means this line is the only trace the failure leaves, and
    // `DatabaseUnavailable` in `infra/lib/observability.ts` counts it by this
    // exact string. Renaming the code silently stops the alarm.
    existence.throws = true;
    existence.throwsWith = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), {
      code: "ECONNREFUSED",
    });
    const [line, ...rest] = await logged(() => run(request("/s/blue-mantis/courses/open-water")));
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      level: "error",
      event: "public_route.existence_unavailable",
      shape: "course",
      code: "ECONNREFUSED",
    });
    // The same absence the refused branch asserts. Held here too, because
    // otherwise adding `error: String(error)` to this branch's `log()` would
    // ship drizzle's wrapper message — the SQL and the bound parameters
    // verbatim, which is the caller's own string — with the suite green.
    expect(JSON.stringify(line)).not.toContain("10.0.0.1");
    expect(JSON.stringify(line)).not.toContain("open-water");
  });

  it("logs a statement the server refused at warn, carrying none of the request's own strings", async () => {
    // A shop slug reaches this lookup unfiltered and length-unbounded on
    // purpose, so `/s/%00` is a statement Postgres refuses — SQLSTATE 22021,
    // once per request, free to send. Logging that at `error` alongside a real
    // outage put whoever was sending it in charge of the alarm, and the line
    // carried their own path *and* drizzle's wrapper message, which is the SQL
    // followed by the bound parameters verbatim.
    refuseWithSqlState();
    const fresh = await freshProxy();
    const lines = await logged(() => runOn(fresh, request("/s/probe-slug")));
    expect(lines).toHaveLength(1);
    // The level is asserted, not just the count: putting this back to `error`
    // would hand whoever is sending `/s/%00` the `AppErrors` alarm.
    expect(lines[0]).toMatchObject({
      level: "warn",
      event: "public_route.existence_query_refused",
      shape: "shop",
      code: "22021",
      swallowed: 1,
    });
    expect(JSON.stringify(lines)).not.toContain("probe-slug");
    expect(JSON.stringify(lines)).not.toContain("invalid byte sequence");
  });

  it("writes one line for a flood of refused statements, and still serves every page", async () => {
    // The line is what an anonymous GET can make the app write, so it is
    // bounded per instance. 200 requests, one line.
    refuseWithSqlState();
    const fresh = await freshProxy();
    const responses: Response[] = [];
    const lines = await logged(async () => {
      for (let i = 0; i < 200; i += 1) {
        responses.push(await runOn(fresh, request("/s/probe-slug")));
      }
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "warn", swallowed: 1 });
    // Failing open is the behaviour the damper must not have disturbed: every
    // one of those requests still served its page rather than a refusal.
    expect(responses.filter((res) => rewriteTarget(res) !== null)).toEqual([]);
  });

  it("carries the swallowed count into the next interval, so the rate stays visible", async () => {
    // Damped is not dropped. The second line says how many the first stood in
    // for, the same as `rate_limit.store_failed`.
    refuseWithSqlState();
    const fresh = await freshProxy();
    const first = await logged(async () => {
      for (let i = 0; i < 200; i += 1) await runOn(fresh, request("/s/probe-slug"));
    });
    expect(first).toHaveLength(1);

    // The unit clock is frozen, so a minute has to be stated rather than waited
    // for.
    const later = new Date(Date.parse(TEST_FROZEN_CLOCK) + 61_000).toISOString();
    vi.stubEnv("DIVEDAY_CLOCK", later);
    try {
      const second = await logged(() => runOn(fresh, request("/s/probe-slug")));
      expect(second).toHaveLength(1);
      expect(second[0]).toMatchObject({
        level: "warn",
        event: "public_route.existence_query_refused",
        swallowed: 200,
      });
    } finally {
      // `vitest.config.ts` sets `DIVEDAY_CLOCK` process-wide and nothing
      // unstubs it between tests, so leaving this stubbed would hand a clock 61
      // seconds ahead to every later test in this worker — and the frozen
      // instant is load-bearing in several of them.
      vi.unstubAllEnvs();
    }
  });

  it("alarms on our own credentials being rejected, mid-flood and undamped", async () => {
    // `28P01` is our own `DATABASE_URL` being refused: no bound parameter
    // produces it, and it takes this whole check back to fail-open soft 404s
    // for every diver. It used to classify into the damped `warn` branch, where
    // no metric counted it and whoever was flooding `/s/%00` could at best
    // delay it by a minute. It is now the `error` line
    // `DatabaseUnavailable` alarms on at one datapoint in five minutes, which
    // is never damped — so it arrives on its first occurrence even while a
    // flood is in progress.
    refuseWithSqlState();
    const fresh = await freshProxy();
    const lines = await logged(async () => {
      for (let i = 0; i < 50; i += 1) await runOn(fresh, request("/s/probe-slug"));
      existence.throwsWith = Object.assign(new Error("password authentication failed"), {
        code: "28P01",
      });
      await runOn(fresh, request("/s/probe-slug"));
      await runOn(fresh, request("/s/probe-slug"));
    });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      level: "warn",
      event: "public_route.existence_query_refused",
      code: "22021",
      swallowed: 1,
    });
    for (const line of lines.slice(1)) {
      expect(line).toMatchObject({
        level: "error",
        event: "public_route.existence_unavailable",
        shape: "shop",
        code: "28P01",
      });
    }
  });

  it("keeps one refused code's flood out of another's bucket", async () => {
    // A single global bucket would let whoever is sending `/s/%00` hold it open
    // and fold every other refused statement into `swallowed`, unreported —
    // letting a stranger choose what an operator can see. Both codes here are
    // class 22 now that the branch is narrowed to the caller's own bytes, and
    // `22P05` must still get its own first line mid-flood.
    refuseWithSqlState();
    const fresh = await freshProxy();
    const lines = await logged(async () => {
      for (let i = 0; i < 50; i += 1) await runOn(fresh, request("/s/probe-slug"));
      const driver = Object.assign(new Error("has no equivalent in encoding"), { code: "22P05" });
      existence.throwsWith = new Error("Failed query", { cause: driver });
      await runOn(fresh, request("/s/probe-slug"));
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ code: "22021", swallowed: 1, level: "warn" });
    expect(lines[1]).toMatchObject({ code: "22P05", swallowed: 1, level: "warn" });
  });

  it("never damps a database failure that is ours", async () => {
    // The other branch is the one worth waking somebody for:
    // `DatabaseUnavailable` alarms at one datapoint in five minutes, so a
    // damper on it would blunt the alarm the split exists to protect.
    existence.throws = true;
    existence.throwsWith = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), {
      code: "ECONNREFUSED",
    });
    const fresh = await freshProxy();
    const lines = await logged(async () => {
      await runOn(fresh, request("/s/blue-mantis"));
      await runOn(fresh, request("/s/blue-mantis"));
    });
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatchObject({
        level: "error",
        event: "public_route.existence_unavailable",
      });
    }
  });
});
