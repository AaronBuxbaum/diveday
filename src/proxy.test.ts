import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMBED_REQUEST_HEADER,
  REFUSED_SHOP_SLUG_HEADER,
  REQUEST_PATH_HEADER,
} from "@/lib/public-site/embed-routes";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import type { PublicRouteQuery } from "./features/public-site/public-route-shape";
import {
  COURSE_PREVIEW_PARAM,
  COURSE_PREVIEW_TTL_MS,
  signCoursePreview,
} from "./features/training/course-preview-gate";
import "@/test/harness";
import { request, run } from "./proxy.test-support";

fileScopedShopContext();

/**
 * The edge refusal's lookup, stubbed at the module boundary: this file is about
 * the proxy's routing decisions rather than about rows. What each
 * lookup *answers* is pinned in `src/features/public-site/public-route-existence.test.ts` against
 * a real database; what the proxy does with the answer is pinned here.
 */
const existence = vi.hoisted(
  (): {
    answer: boolean;
    throws: boolean;
    throwsWith: Error | null;
    asked: PublicRouteQuery[];
    liveShops: Set<string> | null;
    hiddenCourses: Set<string> | null;
  } => ({
    /** What the stubbed lookup answers, and what it was asked. */
    answer: true,
    throws: false,
    /**
     * What a throwing lookup throws. The proxy's `catch` now classifies it, and
     * the two classes take different branches, so "an outage" and "a slug the
     * server refused" have to be distinguishable here.
     */
    throwsWith: null,
    asked: [],
    /**
     * The shops the stub says are really there, whatever `answer` says about the
     * resource under them — `null` to let `answer` speak for both halves alike.
     * Issue #765 is exactly the case where the two differ: the shop is alive, the
     * departure under it is not. One question, two facts back.
     */
    liveShops: null,
    /**
     * Course slugs the stub reports as `hidden` — the row is there and the shop
     * has taken it off its public site. The one flag the proxy applies rather
     * than reports.
     */
    hiddenCourses: null,
  }),
);

/**
 * The capability verifier, with a switch for "what if this raises?".
 *
 * The multibyte signature below is one way to make it raise and is fixed at
 * its source; this is the class. `refusedPublicRoute`'s `catch` serves the page
 * on purpose — a database outage must not take every live shop off the internet
 * — and while the verifier ran inside that `try`, *any* raise from it was an
 * admission rather than a refusal.
 */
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
  // The per-instance memory in front of the lookup is pinned in its own test
  // file; here every ask reaches the stub, so each test sees its own answer.
  rememberedPublicRouteLookup: async (shape: PublicRouteQuery, open: () => Promise<unknown>) => {
    await open();
    existence.asked.push(shape);
    if (existence.throws) throw existence.throwsWith ?? new Error("database unavailable");
    const shopExists = existence.liveShops
      ? existence.liveShops.has(shape.shopSlug)
      : existence.answer;
    // Two answers the real module gives whatever the resource reader would
    // have said, kept here so the stub cannot disagree with it: a segment that
    // could never have been minted names nothing, and nothing at all exists
    // under a shop that does not.
    if (shape.kind === "malformed") return { exists: false, shopExists, hidden: false };
    const hidden =
      shape.kind === "course" && (existence.hiddenCourses?.has(shape.courseSlug) ?? false);
    return { exists: shopExists && existence.answer, shopExists, hidden };
  },
}));

// The real better-auth cookie cache wants a matching encrypted payload; the
// behavior under test is everything the proxy does *around* the auth
// decision — header stamping, the override-list wire protocol, frame denial
// — so stub the cookie helpers as "a signed-in owner of blue-mantis", the
// one identity that never trips a redirect on any route these tests visit
// (a bare `/shop` or `/sign-in` request would, and none of them are).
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

describe("proxy request-header forwarding", () => {
  it("forwards the complete request with trusted stamps, including the cookie", async () => {
    // NextResponse.next emits the forwarding protocol from the supplied
    // request headers. Keep the cookie assertion: omitting it would sign every
    // visitor out on their next navigation.
    const res = await run(
      request("/shop/blue-mantis/divers", { cookie: "better-auth.session_token=abc" }),
    );
    const surviving = (res.headers.get("x-middleware-override-headers") ?? "").split(",");
    expect(surviving).toContain("cookie");
    expect(surviving).toContain(EMBED_REQUEST_HEADER);
    expect(surviving).toContain(REQUEST_PATH_HEADER);
    expect(res.headers.get("x-middleware-request-cookie")).toBe("better-auth.session_token=abc");
    expect(res.headers.get(`x-middleware-request-${EMBED_REQUEST_HEADER}`)).toBe("");
    expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe(
      "/shop/blue-mantis/divers",
    );
  });

  it("overwrites client-supplied copies of both trusted headers", async () => {
    const res = await run(
      request("/shop/blue-mantis/divers", {
        [EMBED_REQUEST_HEADER]: "1",
        [REQUEST_PATH_HEADER]: "/shop/blue-mantis/schedule",
      }),
    );
    // The spoofed "this is an embed of a public page" pair comes out as what
    // the request actually is: a plain staff-route visit.
    expect(res.headers.get(`x-middleware-request-${EMBED_REQUEST_HEADER}`)).toBe("");
    expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe(
      "/shop/blue-mantis/divers",
    );
  });
});

/**
 * **A frame is where the URL is**. The framing exception, the
 * embed header and the host's look are decided by the path alone: everything
 * under `/s/<slug>/embed/` that renders, and nothing else. No query parameter
 * grants any of it, so there is no repeated or forged one to weigh, and the
 * proxy rewrites no page onto another segment.
 */
describe("proxy embed handling", () => {
  const TRIP_ID = "11111111-2222-4333-8444-555555555555";

  beforeEach(() => {
    existence.answer = true;
    existence.throws = false;
    existence.liveShops = null;
    existence.asked.length = 0;
  });

  it("grants the framing exception to the calendar, every widget and the framed trip page", async () => {
    for (const url of [
      "/s/blue-mantis/embed/calendar",
      "/s/blue-mantis/embed/grid",
      "/s/blue-mantis/embed/reviews",
      `/s/blue-mantis/embed/trip/${TRIP_ID}`,
    ]) {
      const res = await run(request(url));
      expect(res.headers.get(`x-middleware-request-${EMBED_REQUEST_HEADER}`), url).toBe("1");
      expect(res.headers.get("X-Frame-Options"), url).toBeNull();
      // The framing exception is about `frame-ancestors` and nothing else. An
      // embedded page is still a page of this app, so it keeps the rest of the
      // policy.
      const csp = res.headers.get("Content-Security-Policy") ?? "";
      expect(csp, url).not.toContain("frame-ancestors");
      expect(csp, url).toContain("object-src 'none'");
      // Nothing is rewritten: the path the host framed is the page that renders.
      expect(res.headers.get("x-middleware-rewrite"), url).toBeNull();
      expect(res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`), url).toBe(url);
    }
  });

  it("denies framing on the storefront and the trip page, whatever their query says", async () => {
    for (const url of [
      "/s/blue-mantis",
      "/s/blue-mantis?embed=1",
      `/s/blue-mantis/trips/${TRIP_ID}`,
      `/s/blue-mantis/trips/${TRIP_ID}?embed=1&booking=abc`,
      "/shop/blue-mantis/divers?embed=1",
    ]) {
      const res = await run(request(url));
      expect(res.headers.get(`x-middleware-request-${EMBED_REQUEST_HEADER}`), url).toBe("");
      expect(res.headers.get("X-Frame-Options"), url).toBe("DENY");
      expect(res.headers.get("Content-Security-Policy") ?? "", url).toContain(
        "frame-ancestors 'none'",
      );
      expect(res.headers.get("x-middleware-rewrite"), url).toBeNull();
    }
  });

  it("ignores a client-supplied embed header on a page that is not a frame", async () => {
    const res = await run(request("/s/blue-mantis", { [EMBED_REQUEST_HEADER]: "1" }));
    expect(res.headers.get(`x-middleware-request-${EMBED_REQUEST_HEADER}`)).toBe("");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("forwards only a well-formed host color and face, and drops anything else", async () => {
    const good = await run(
      request("/s/blue-mantis/embed/courses?brand=%23B45309&font=Georgia%2C%20serif"),
    );
    expect(good.headers.get("x-middleware-request-x-diveday-embed-brand")).toBe("#b45309");
    expect(good.headers.get("x-middleware-request-x-diveday-embed-font")).toBe("Georgia, serif");
    const hostile = await run(
      request(
        "/s/blue-mantis/embed/courses?brand=javascript%3Aalert(1)&font=%3C%2Fstyle%3E%3Cscript%3E",
      ),
    );
    expect(hostile.headers.get("x-middleware-request-x-diveday-embed-brand")).toBe("");
    expect(hostile.headers.get("x-middleware-request-x-diveday-embed-font")).toBe("");
    // And never on the storefront itself, which is not an embed request.
    const storefront = await run(request("/s/blue-mantis?brand=%23b45309"));
    expect(storefront.headers.get("x-middleware-request-x-diveday-embed-brand")).toBe("");
  });

  it("refuses with a plain 404 the segments the deleted ?embed=1 rewrite used to land on", async () => {
    for (const url of ["/s/blue-mantis/embed/schedule", "/s/blue-mantis/embed/schedule?embed=1"]) {
      const res = await run(request(url));
      expect(res.status, url).toBe(404);
    }
    // The old trip segment names nothing under the trip, so it is the shop's own 404.
    const trip = await run(request(`/s/blue-mantis/trips/${TRIP_ID}/embed?embed=1`));
    expect(trip.headers.get("x-middleware-rewrite")).toContain("/_not-found");
    expect(trip.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("judges the framed trip page like the trip page: a missing departure is a refusal", async () => {
    existence.answer = false;
    const res = await run(request(`/s/blue-mantis/embed/trip/${TRIP_ID}`));
    expect(new URL(res.headers.get("x-middleware-rewrite") ?? "").pathname).toBe("/_not-found");
    expect(existence.asked).toEqual([{ kind: "trip", shopSlug: "blue-mantis", tripId: TRIP_ID }]);
  });

  it("judges the calendar like the storefront: the lookup is the shop's", async () => {
    await run(request("/s/blue-mantis/embed/calendar"));
    expect(existence.asked).toEqual([{ kind: "shop", shopSlug: "blue-mantis" }]);
  });
});

/**
 * **A hidden course is the one flag the edge applies**.
 *
 * Course slugs are minted from a shared template catalogue, so leaving
 * `is_active` entirely to the page put a draft on 200 and a slug that never
 * existed on 404, and a dozen guesses read a shop's unpublished drafts off the
 * status line. The previewer is told apart by what they carry, never by a guess
 * at who they are — the three cheaper mechanisms and why each is worse than the
 * disclosure are in `src/features/public-site/public-route-existence.ts`'s invariant block.
 */
describe("a hidden course at the edge", () => {
  const SHOP = "blue-mantis";
  const COURSE = "open-water";

  beforeEach(() => {
    existence.answer = true;
    existence.throws = false;
    existence.throwsWith = null;
    existence.asked = [];
    existence.liveShops = null;
    existence.hiddenCourses = new Set([COURSE]);
    preview.throws = false;
  });

  function rewriteTarget(res: Response): string | null {
    const value = res.headers.get("x-middleware-rewrite");
    return value ? new URL(value).pathname : null;
  }

  function previewUrl(token: string, course = COURSE): string {
    return `/s/${SHOP}/courses/${course}?${COURSE_PREVIEW_PARAM}=${encodeURIComponent(token)}`;
  }

  it("refuses it to a reader carrying nothing", async () => {
    const res = await run(request(`/s/${SHOP}/courses/${COURSE}`));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  it("frames that refusal as the shop's own, because the shop is alive", async () => {
    // Issue #765's rule, unchanged by this: a diver whose link died is owed the
    // shop's own 404 and not DiveDay's sales page. The course is the dead half,
    // never the shop.
    const res = await run(request(`/s/${SHOP}/courses/${COURSE}`));
    expect(res.headers.get(`x-middleware-request-${REFUSED_SHOP_SLUG_HEADER}`)).toBe(SHOP);
  });

  it("serves it to a reader carrying a preview this deployment minted for it", async () => {
    const res = await run(request(previewUrl(signCoursePreview(SHOP, COURSE))));
    expect(rewriteTarget(res)).toBeNull();
  });

  it("refuses a preview minted for another course on the same shop", async () => {
    // The scope is the two segments the route resolved, so one draft's link is
    // not a skeleton key for the shop's namespace — which is the thing being
    // protected.
    const res = await run(request(previewUrl(signCoursePreview(SHOP, "rescue-diver"))));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  it("refuses a preview whose ten minutes are up", async () => {
    const stale = signCoursePreview(SHOP, COURSE, nowMs() - COURSE_PREVIEW_TTL_MS - 1);
    const res = await run(request(previewUrl(stale)));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  it("refuses an unsigned parameter that merely looks like one", async () => {
    const res = await run(request(previewUrl(`${nowMs() + 60_000}.not-a-signature`)));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  /**
   * **The end-to-end shape of the fail-open**.
   *
   * The gate's own test pins that a 43-character, 44-byte signature returns
   * false instead of raising. This pins what a raise would have *cost*: the
   * verifier ran inside the database `try`, whose `catch` serves the page, so
   * one unauthenticated request per guess answered 200 for a hidden course and
   * 404 for a slug that never existed — the oracle, reopened, with no token.
   * Both halves are the fix and this is the half that says why: the `try` now
   * holds the read alone, so nothing but a database failure can reach the
   * decision that fails open.
   */
  it("refuses a hidden course to a parameter built to make the verifier raise", async () => {
    const signature = `${"a".repeat(42)}\u00e9`;
    expect(signature.length).toBe(43);
    expect(Buffer.from(signature).length).toBe(44);
    const res = await run(request(previewUrl(`${nowMs() + 60_000}.${signature}`)));
    expect(rewriteTarget(res)).toBe("/_not-found");
  });

  /**
   * And the class rather than the instance: whatever makes the verifier raise
   * next, the answer is a refusal. The `try` around the lookup holds the
   * database read alone, so the decision that fails open is reachable only by
   * the failure it was reasoned about.
   */
  it("refuses a hidden course when the verifier raises for any reason at all", async () => {
    preview.throws = true;
    await expect(run(request(previewUrl(signCoursePreview(SHOP, COURSE))))).rejects.toThrow(
      "verifier raised",
    );
  });

  it("leaves a course the shop has not hidden completely alone", async () => {
    existence.hiddenCourses = new Set();
    const res = await run(request(`/s/${SHOP}/courses/${COURSE}`));
    expect(rewriteTarget(res)).toBeNull();
    // And the parameter buys nothing anywhere else: a published course was
    // never going to be refused, so nothing about it depends on the token.
    expect(existence.asked).toEqual([{ kind: "course", shopSlug: SHOP, courseSlug: COURSE }]);
  });
});

/**
 * **The offline manifests have no shop in their address**. The page is
 * `/offline-manifest`, outside the staff shell on purpose, since it has to open
 * with no network and no session. A staffer who types the shape every other
 * staff page has got a staff 404, at exactly the moment they were thinking
 * about being offline. The edge sends that shape to the real page.
 */
describe("the staff-shaped offline manifest address", () => {
  it("308s /shop/<slug>/offline-manifest to /offline-manifest, keeping its query", async () => {
    for (const [from, to] of [
      ["/shop/blue-mantis/offline-manifest", "/offline-manifest"],
      ["/shop/blue-mantis/offline-manifest/", "/offline-manifest"],
      ["/shop/another-shop/offline-manifest?trip=abc", "/offline-manifest?trip=abc"],
    ] as const) {
      const res = await run(request(from));
      expect(res.status, from).toBe(308);
      const location = new URL(res.headers.get("location") ?? "", "http://x");
      expect(location.origin, from).toBe(new URL(request(from).url).origin);
      expect(`${location.pathname}${location.search}`, from).toBe(to);
    }
  });

  it("leaves every other address with the words in it alone", async () => {
    for (const path of [
      "/offline-manifest",
      "/shop/blue-mantis/offline-manifest/extra",
      "/shop/blue-mantis/trips/abc/offline-manifest",
      "/shop/offline-manifest",
      "/s/blue-mantis/offline-manifest",
    ]) {
      expect((await run(request(path))).headers.get("location") ?? "", path).not.toMatch(
        /\/offline-manifest$/,
      );
    }
  });
});

describe("the partner referral cookie (issue #1285)", () => {
  /**
   * A real top-level navigation. `SameSite` does not stop a cross-site
   * `Set-Cookie` — it governs what is *sent*, not what is stored — so an
   * `<img src="…?utm_source=partner&utm_campaign=rival">` on any page would
   * otherwise plant an attribution on every visitor it has. `Sec-Fetch-*` is
   * browser-set and unforgeable by page script, so a document navigation is
   * the one shape that mints.
   */
  const NAVIGATION = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };

  function setCookie(res: Response): string | null {
    return res.headers.get("set-cookie");
  }

  it("remembers the partner a storefront visit arrived through, bound to that shop", async () => {
    const res = await run(
      request("/s/blue-mantis?utm_source=partner&utm_medium=referral&utm_campaign=coral-sands", {
        ...NAVIGATION,
      }),
    );
    const cookie = setCookie(res);
    // The shop is *in the value*: one cookie covers the whole /s/ namespace, so
    // the booking action has to be able to tell whose link minted it.
    expect(cookie).toContain("diveday_ref=blue-mantis%3Acoral-sands");
    // HttpOnly so the page cannot steer what the booking action reads; scoped
    // to /s/ so it is never sent up with a staff request.
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/s/");
    // Never cached: the value is a pure function of the URL, but only a cache
    // that keys on the query string can be trusted to keep it that way.
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("writes nothing at all for an ordinary storefront visit", async () => {
    expect(setCookie(await run(request("/s/blue-mantis", { ...NAVIGATION })))).toBeNull();
    expect(
      setCookie(
        await run(
          request("/s/blue-mantis?utm_source=newsletter&utm_campaign=spring", { ...NAVIGATION }),
        ),
      ),
    ).toBeNull();
  });

  it("refuses to mint on anything but a document navigation", async () => {
    const link = "/s/blue-mantis?utm_source=partner&utm_campaign=rival-hotel";
    // What an <img> on a hostile page produces. X-Frame-Options refuses an
    // iframe only *after* the response and its headers were processed, so the
    // refusal has to happen here.
    expect(
      setCookie(
        await run(request(link, { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" })),
      ),
    ).toBeNull();
    expect(
      setCookie(
        await run(request(link, { "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" })),
      ),
    ).toBeNull();
    expect(
      setCookie(await run(request(link, { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }))),
    ).toBeNull();
    // No headers at all — an old browser or a non-browser client. Mints nothing
    // rather than falling back to trusting it.
    expect(setCookie(await run(request(link)))).toBeNull();
  });

  it("never writes one outside the diver-facing namespace", async () => {
    expect(
      setCookie(
        await run(
          request("/shop/blue-mantis?utm_source=partner&utm_campaign=x", { ...NAVIGATION }),
        ),
      ),
    ).toBeNull();
    expect(
      setCookie(await run(request("/?utm_source=partner&utm_campaign=x", { ...NAVIGATION }))),
    ).toBeNull();
  });

  it("stores the slug, never what the URL happened to say", async () => {
    const res = await run(
      request(
        "/s/blue-mantis?utm_source=partner&utm_campaign=%3Cscript%3Ealert(1)%3C%2Fscript%3E",
        { ...NAVIGATION },
      ),
    );
    expect(setCookie(res)).toContain("diveday_ref=blue-mantis%3Ascript-alert-1-script");
  });
});
