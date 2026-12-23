// The default `node` environment, as the worker's own test: this module runs
// in a service worker, never in a DOM context.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  READY_CACHE_NAME,
  READY_FORGOTTEN_CACHE_NAME,
  readyCopyKey,
  readyPathHash,
} from "@/lib/boarding/ready-offline";
import {
  beginReadyPageRequest,
  forgetReadyPage,
  isReadyScope,
  READY_COPY_LIMIT,
  READY_COPY_MAX_AGE_MS,
  readyPageFallback,
  readyPagePath,
  saveReadyPage,
} from "./ready-page-cache";
import { DAY_MS, livePage, NOW, page, snapshotOf, stubSnapshotReply } from "./ready-test-support";

const ORIGIN = "https://dive.day";
const TOKEN = `c1.${"A".repeat(22)}.${"A".repeat(43)}`;
const OTHER = `c1.${"B".repeat(22)}.${"B".repeat(43)}`;
const copyKeyOf = async (path: string) => readyCopyKey(await readyPathHash(path));

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A Cache Storage with just the surface the module uses, keyed by path. */
function fakeStorage() {
  const caches = new Map<string, Map<string, Response>>();
  const pathOf = (key: RequestInfo | URL) =>
    new URL(key instanceof Request ? key.url : key, ORIGIN).pathname;
  const storage = {
    delete: async (name: string) => caches.delete(name),
    keys: async () => [...caches.keys()],
    open: async (name: string) => {
      const entries = caches.get(name) ?? new Map<string, Response>();
      caches.set(name, entries);
      return {
        keys: async () => [...entries.keys()].map((path) => new Request(`${ORIGIN}${path}`)),
        delete: async (key: RequestInfo | URL) => entries.delete(pathOf(key)),
        put: async (key: RequestInfo | URL, response: Response) => {
          entries.set(pathOf(key), response);
        },
        match: async (key: RequestInfo | URL) => entries.get(pathOf(key))?.clone(),
      };
    },
  };
  return { storage: storage, caches };
}

describe("readyPagePath", () => {
  it("answers a readiness link on this origin and nothing else", () => {
    expect(readyPagePath(new URL(`${ORIGIN}/ready/${TOKEN}`), ORIGIN)).toBe(`/ready/${TOKEN}`);
    expect(readyPagePath(new URL(`${ORIGIN}/ready/${TOKEN}?saved=seat`), ORIGIN)).toBe(
      `/ready/${TOKEN}`,
    );
    expect(readyPagePath(new URL(`https://evil.example/ready/${TOKEN}`), ORIGIN)).toBeNull();
    expect(readyPagePath(new URL(`${ORIGIN}/ready/${TOKEN}/forms`), ORIGIN)).toBeNull();
    expect(readyPagePath(new URL(`${ORIGIN}/ready/short`), ORIGIN)).toBeNull();
    // A bare 43-character random token is not a link.
    expect(readyPagePath(new URL(`${ORIGIN}/ready/${"A".repeat(43)}`), ORIGIN)).toBeNull();
    expect(readyPagePath(new URL(`${ORIGIN}/shop/blue-mantis`), ORIGIN)).toBeNull();
  });
});

describe("isReadyScope", () => {
  it("is the diver's registration only", () => {
    expect(isReadyScope(`${ORIGIN}/ready/`)).toBe(true);
    expect(isReadyScope(`${ORIGIN}/`)).toBe(false);
    expect(isReadyScope(undefined)).toBe(false);
  });
});

describe("saveReadyPage and readyPageFallback", () => {
  let store: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    store = fakeStorage();
  });

  it("keeps each link's own copy and serves each by its own path (finding 05)", async () => {
    expect(
      await saveReadyPage({
        storage: store.storage,
        path: `/ready/${OTHER}`,
        response: page("first child"),
        now: NOW,
      }),
    ).toBe(true);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path: `/ready/${TOKEN}`,
        response: page("second child"),
        now: NOW,
      }),
    ).toBe(true);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(2);

    const second = await readyPageFallback(store.storage, `/ready/${TOKEN}`, NOW + 1000);
    expect(await second?.text()).toContain("second child");
    const first = await readyPageFallback(store.storage, `/ready/${OTHER}`, NOW + 1000);
    expect(await first?.text()).toContain("first child");
  });

  it("keeps the most recently saved links and drops the oldest past the limit", async () => {
    const paths = Array.from(
      { length: READY_COPY_LIMIT + 2 },
      (_, index) => `/ready/c1.${String(index).padStart(22, "A")}.${"A".repeat(43)}`,
    );
    for (const [index, path] of paths.entries()) {
      expect(
        await saveReadyPage({
          storage: store.storage,
          path,
          response: page(`link ${index}`),
          now: NOW + index,
        }),
      ).toBe(true);
    }
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(READY_COPY_LIMIT);
    const now = NOW + paths.length;
    expect(await readyPageFallback(store.storage, paths[0] ?? "", now)).toBeUndefined();
    expect(await readyPageFallback(store.storage, paths[1] ?? "", now)).toBeUndefined();
    const newest = await readyPageFallback(store.storage, paths.at(-1) ?? "", now);
    expect(await newest?.text()).toContain(`link ${paths.length - 1}`);
  });

  /**
   * Two saves of the same page overlap (the navigation's and the page's own
   * keep request). A reload with no signal that lands between them must still
   * find a copy, so a save replaces the copy and never empties the cache first.
   */
  it("never leaves the cache without a copy while it replaces one", async () => {
    expect(
      await saveReadyPage({
        storage: store.storage,
        path: `/ready/${TOKEN}`,
        response: page("first"),
        now: NOW,
      }),
    ).toBe(true);
    const entries = store.caches.get(READY_CACHE_NAME);
    const sizes: number[] = [];
    const open = store.storage.open.bind(store.storage);
    const watched = {
      delete: store.storage.delete.bind(store.storage),
      open: async (name: string) => {
        const cache = await open(name);
        return {
          ...cache,
          delete: async (key: RequestInfo | URL) => {
            const deleted = await cache.delete(key);
            sizes.push(entries?.size ?? 0);
            return deleted;
          },
        };
      },
    };
    expect(
      await saveReadyPage({
        storage: watched,
        path: `/ready/${TOKEN}`,
        response: page("second"),
        now: NOW,
      }),
    ).toBe(true);
    expect(sizes).not.toContain(0);
    const served = await readyPageFallback(store.storage, `/ready/${TOKEN}`, NOW);
    expect(await served?.text()).toContain("second");
  });

  /**
   * Security review of layer 8, D1: Cache Storage is origin-wide, so any
   * same-origin script can list its keys. Each copy is filed under a hash of
   * its path, a key that carries no token.
   */
  it("files the copy under a key that names no token", async () => {
    await saveReadyPage({
      storage: store.storage,
      path: `/ready/${TOKEN}`,
      response: page(),
      now: NOW,
    });
    const keys = [...(store.caches.get(READY_CACHE_NAME)?.keys() ?? [])];
    expect(keys).toHaveLength(1);
    expect(keys.join(" ")).not.toContain(TOKEN);
    const kept = store.caches.get(READY_CACHE_NAME)?.values().next().value;
    expect([...(kept?.headers.values() ?? [])].join(" ")).not.toContain(TOKEN);
  });

  /**
   * **The stored bytes are the snapshot, never the page**. The
   * live page here carries every capability the old rewriter hunted for, and
   * none of it may reach Cache Storage or the document served from it.
   */
  it("stores the server's snapshot and nothing of the live page", async () => {
    const path = `/ready/${TOKEN}`;
    const claim = `c1.${"C".repeat(22)}.${"C".repeat(43)}`;
    const recap = `cmVjYXA6${"r".repeat(70)}.${"S".repeat(43)}`;
    const secrets = [
      TOKEN,
      claim,
      recap,
      "checkout.stripe.com",
      "$ACTION_",
      "__next_f",
      "<script",
      "main-app.js",
    ];
    const hostile = [
      `<a href="/ready/${TOKEN}/forms">Forms</a>`,
      `<a href="/claim/${claim}">Seat</a>`,
      `<a href="https://checkout.stripe.com/c/pay/cs_test_a1B2c3">Tip</a>`,
      `<input type="hidden" name="$ACTION_KEY" value="${recap}"/>`,
      `<script>self.__next_f.push([1,"${claim}"])</script>`,
      `<script src="/_next/static/chunks/main-app.js"></script>`,
    ].join("");
    const fetchMock = stubSnapshotReply(snapshotOf("<p>Where to go</p>"));
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(hostile), now: NOW }),
    ).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      `${path}/offline`,
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );

    const kept = store.caches.get(READY_CACHE_NAME)?.values().next().value;
    const stored = (await kept?.clone().text()) ?? "";
    const headers = [...(kept?.headers.values() ?? [])].join(" ");
    const served = await readyPageFallback(store.storage, path, NOW + 1000);
    const text = (await served?.text()) ?? "";
    expect(text).toContain("Where to go");
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
      expect(headers).not.toContain(secret);
      expect(text).not.toContain(secret);
    }
    expect(await readyPageFallback(store.storage, `/ready/${OTHER}`, NOW + 1000)).toBeUndefined();
  });

  it("serves a document that can run nothing and reach nowhere", async () => {
    await saveReadyPage({
      storage: store.storage,
      path: `/ready/${TOKEN}`,
      response: page(),
      now: NOW,
    });
    const served = await readyPageFallback(store.storage, `/ready/${TOKEN}`, NOW + 1000);
    const policy = served?.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toContain("script-src");
    expect(served?.headers.get("content-type")).toContain("text/html");
    expect(served?.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("clears the copy when the server says there is nothing to keep", async () => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({ storage: store.storage, path, response: page(), now: NOW });
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(1);
    stubSnapshotReply(new Response("Not found", { status: 404 }));
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);
    expect(await readyPageFallback(store.storage, path, NOW)).toBeUndefined();
  });

  it("clears the copy when the snapshot is already past its own date", async () => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({ storage: store.storage, path, response: page(), now: NOW });
    stubSnapshotReply(snapshotOf("<p>x</p>", { keepUntil: NOW }));
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);
  });

  it.each([
    ["a server error", () => new Response("boom", { status: 500 })],
    ["a throttle", () => new Response("slow down", { status: 429 })],
    ["not JSON", () => new Response("<p>html</p>", { headers: { "content-type": "text/html" } })],
    [
      "malformed JSON",
      () => new Response("{", { headers: { "content-type": "application/json" } }),
    ],
    [
      "a snapshot missing a document",
      () => Response.json({ generatedAt: NOW, keepUntil: NOW + DAY_MS, saved: "<p>x</p>" }),
    ],
    [
      "a snapshot with a fractional instant",
      () => Response.json({ ...snapshotOf(), generatedAt: NOW + 0.5 }),
    ],
  ])("keeps the previous copy when the snapshot answer is %s", async (_case, reply) => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({ storage: store.storage, path, response: page("previous"), now: NOW });
    stubSnapshotReply(async () => reply());
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    expect(await (await readyPageFallback(store.storage, path, NOW))?.text()).toContain("previous");
  });

  it("keeps the previous copy when the snapshot cannot be fetched or is redirected", async () => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({ storage: store.storage, path, response: page("previous"), now: NOW });
    stubSnapshotReply(async () => {
      throw new TypeError("redirect mode is error");
    });
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    const redirected = Response.json(snapshotOf("<p>elsewhere</p>"));
    Object.defineProperty(redirected, "redirected", { value: true });
    stubSnapshotReply(async () => redirected);
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    expect(await (await readyPageFallback(store.storage, path, NOW))?.text()).toContain("previous");
  });

  it("deletes a copy that is not a snapshot, never on another path's probe", async () => {
    await saveReadyPage({
      storage: store.storage,
      path: `/ready/${TOKEN}`,
      response: page(),
      now: NOW,
    });
    const key = await copyKeyOf(`/ready/${TOKEN}`);
    const cache = await store.storage.open(READY_CACHE_NAME);
    const previous = await cache.match(key);
    // A copy that lost a document, or whose body is not JSON at all.
    for (const body of [`<html><p>A saved page</p></html>`, `{"saved":"<p>x</p>"}`]) {
      await cache.put(key, new Response(body, { headers: previous?.headers }));
      expect(
        await readyPageFallback(store.storage, `/ready/${OTHER}`, NOW + 1_000),
      ).toBeUndefined();
      expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(1);
      expect(
        await readyPageFallback(store.storage, `/ready/${TOKEN}`, NOW + 1_000),
      ).toBeUndefined();
      expect(store.caches.get(READY_CACHE_NAME)?.size ?? 0).toBe(0);
    }
  });

  /**
   * D2: a copy does not outlive the trip it is for (the page names the day
   * after the boat is due back), and a page that names no day (a cancelled
   * booking, a dead link) clears it rather than replacing it.
   */
  it("stops serving the copy the moment the page said, and keeps none the page did not ask for", async () => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({
      storage: store.storage,
      path,
      response: page("x", {}, NOW + 1000),
      now: NOW,
    });
    expect(await readyPageFallback(store.storage, path, NOW + 999)).toBeDefined();
    expect(await readyPageFallback(store.storage, path, NOW + 1001)).toBeUndefined();
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);

    await saveReadyPage({ storage: store.storage, path, response: page(), now: NOW });
    stubSnapshotReply(new Response("Not found", { status: 404 }));
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: livePage("<p>Cancelled</p>"),
        now: NOW,
      }),
    ).toBe(false);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("x", {}, NOW - 1),
        now: NOW,
      }),
    ).toBe(false);
  });

  it("forgets the copy for a path, and only that path's", async () => {
    await saveReadyPage({
      storage: store.storage,
      path: `/ready/${TOKEN}`,
      response: page(),
      now: NOW,
    });
    await forgetReadyPage(store.storage, `/ready/${OTHER}`, NOW);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(1);
    await forgetReadyPage(store.storage, `/ready/${TOKEN}`, NOW);
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);
  });

  it("keeps the request markers bounded across many forgotten paths", async () => {
    for (let index = 0; index < 20; index += 1) {
      await forgetReadyPage(store.storage, `/ready/${String(index).padStart(43, "A")}`, NOW);
    }
    expect(store.caches.get(READY_FORGOTTEN_CACHE_NAME)?.size ?? 0).toBeLessThanOrEqual(
      READY_COPY_LIMIT * 2,
    );
  });

  /**
   * On a slow link a keep
   * request's fetch can start before the cancel and answer after it. What it
   * brings back is the pre-cancel page, and it must not revive the copy.
   */
  it("stores nothing from a fetch that began before the path was forgotten", async () => {
    const path = `/ready/${TOKEN}`;
    const staleRequest = await beginReadyPageRequest(store.storage, path);
    await forgetReadyPage(store.storage, path, NOW + 10);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("stale"),
        now: NOW + 20,
        request: staleRequest,
      }),
    ).toBe(false);
    expect(store.caches.get(READY_CACHE_NAME)?.size ?? 0).toBe(0);
    // A load asked for after the forget is kept as ever, and another path is untouched.
    const freshRequest = await beginReadyPageRequest(store.storage, path);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("fresh"),
        now: NOW + 20,
        request: freshRequest,
      }),
    ).toBe(true);
    const otherRequest = await beginReadyPageRequest(store.storage, `/ready/${OTHER}`);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path: `/ready/${OTHER}`,
        response: page("other"),
        now: NOW + 20,
        request: otherRequest,
      }),
    ).toBe(true);
  });

  it("keeps the cancellation epoch across worker restart when the device clock moves backward", async () => {
    const path = `/ready/${TOKEN}`;
    const request = await beginReadyPageRequest(store.storage, path);
    const cancellationObserved = NOW - 10;
    await forgetReadyPage(store.storage, path, cancellationObserved);
    vi.resetModules();
    const restarted = await import("./ready-page-cache");

    expect(
      await restarted.saveReadyPage({
        storage: store.storage,
        path,
        response: page("pre-cancel page"),
        now: NOW + 20,
        request,
      }),
    ).toBe(false);
    expect(await restarted.readyPageFallback(store.storage, path, NOW + 20)).toBeUndefined();
  });

  it("lets only the newest overlapping request publish, even after a worker restart", async () => {
    const path = `/ready/${TOKEN}`;
    const older = await beginReadyPageRequest(store.storage, path);
    const newer = await beginReadyPageRequest(store.storage, path);

    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("newer response"),
        now: NOW,
        request: newer,
      }),
    ).toBe(true);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("older response"),
        now: NOW,
        request: older,
      }),
    ).toBe(false);
    expect(await (await readyPageFallback(store.storage, path, NOW))?.text()).toContain(
      "newer response",
    );
  });

  it("drops the copy a save put down when the forget lands while it was storing", async () => {
    const path = `/ready/${TOKEN}`;
    const request = await beginReadyPageRequest(store.storage, path);
    const open = store.storage.open.bind(store.storage);
    let forgot = false;
    let forgetting: Promise<boolean> | undefined;
    const racing = {
      delete: store.storage.delete.bind(store.storage),
      open: async (name: string) => {
        const cache = await open(name);
        return {
          ...cache,
          put: async (key: RequestInfo | URL, response: Response) => {
            await cache.put(key, response);
            if (!forgot && name === READY_CACHE_NAME) {
              forgot = true;
              forgetting = forgetReadyPage(store.storage, path, NOW + 10);
            }
          },
        };
      },
    };
    expect(
      await saveReadyPage({
        storage: racing,
        path,
        response: page("stale"),
        now: NOW + 20,
        request,
      }),
    ).toBe(false);
    expect(await forgetting).toBe(true);
    expect(store.caches.get(READY_CACHE_NAME)?.size ?? 0).toBe(0);
  });

  it("removes a stale copy when cancellation lands after validation but before the write completes", async () => {
    const path = `/ready/${TOKEN}`;
    const request = await beginReadyPageRequest(store.storage, path);
    const open = store.storage.open.bind(store.storage);
    let enteredPut: (() => void) | undefined;
    let releasePut: (() => void) | undefined;
    const putEntered = new Promise<void>((resolve) => {
      enteredPut = resolve;
    });
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    const racing = {
      delete: store.storage.delete.bind(store.storage),
      open: async (name: string) => {
        const cache = await open(name);
        return {
          ...cache,
          put: async (key: RequestInfo | URL, response: Response) => {
            if (name === READY_CACHE_NAME) {
              enteredPut?.();
              await putGate;
            }
            await cache.put(key, response);
          },
        };
      },
    };
    const saving = saveReadyPage({
      storage: racing,
      path,
      response: page("pre-cancel page"),
      now: NOW,
      request,
    });

    await putEntered;
    const forgetting = forgetReadyPage(store.storage, path, NOW - 10);
    releasePut?.();

    expect(await saving).toBe(false);
    expect(await forgetting).toBe(true);
    expect(store.caches.get(READY_CACHE_NAME)?.size ?? 0).toBe(0);
  });

  /** Finding 3: a forget that cannot read the copy takes the whole cache rather than none of it. */
  it("deletes the whole copy cache when the forget itself fails", async () => {
    await saveReadyPage({
      storage: store.storage,
      path: `/ready/${TOKEN}`,
      response: page(),
      now: NOW,
    });
    const broken = {
      delete: store.storage.delete.bind(store.storage),
      open: async () => {
        throw new Error("storage gone");
      },
    };
    await forgetReadyPage(broken, `/ready/${TOKEN}`, NOW);
    expect(store.caches.has(READY_CACHE_NAME)).toBe(false);
  });

  it("does not acknowledge a failed epoch write or let an in-flight save republish", async () => {
    const path = `/ready/${TOKEN}`;
    const pendingRequest = beginReadyPageRequest(store.storage, path);
    const broken = {
      delete: store.storage.delete.bind(store.storage),
      open: async (name: string) => {
        const cache = await store.storage.open(name);
        if (name !== READY_FORGOTTEN_CACHE_NAME) return cache;
        return {
          ...cache,
          put: async () => {
            throw new Error("quota exceeded");
          },
        };
      },
    };

    const forgetting = forgetReadyPage(broken, path, NOW);
    const request = await pendingRequest;
    expect(await forgetting).toBe(false);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("pre-forget response"),
        now: NOW,
        request,
      }),
    ).toBe(false);
    expect(store.caches.get(READY_CACHE_NAME)?.size ?? 0).toBe(0);

    // A later request durably replaces the old request ID even though the
    // dedicated forget attempt failed; after restart, the old response stays stale.
    await beginReadyPageRequest(store.storage, path);
    vi.resetModules();
    const restarted = await import("./ready-page-cache");
    expect(
      await restarted.saveReadyPage({
        storage: store.storage,
        path,
        response: page("pre-forget response"),
        now: NOW,
        request,
      }),
    ).toBe(false);
  });

  it("keeps nothing that is not the page itself", async () => {
    const path = `/ready/${TOKEN}`;
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("x", { status: 404 }),
        now: NOW,
      }),
    ).toBe(false);
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: new Response("{}", { headers: { "content-type": "application/json" } }),
        now: NOW,
      }),
    ).toBe(false);
    const redirected = page();
    Object.defineProperty(redirected, "redirected", { value: true });
    expect(
      await saveReadyPage({ storage: store.storage, path, response: redirected, now: NOW }),
    ).toBe(false);
    const opaque = page();
    Object.defineProperty(opaque, "type", { value: "opaque" });
    expect(await saveReadyPage({ storage: store.storage, path, response: opaque, now: NOW })).toBe(
      false,
    );
    expect(await readyPageFallback(store.storage, path, NOW)).toBeUndefined();
  });

  it("deletes a copy older than two weeks rather than serving it", async () => {
    const path = `/ready/${TOKEN}`;
    await saveReadyPage({ storage: store.storage, path, response: page(), now: NOW });
    expect(await readyPageFallback(store.storage, path, NOW + READY_COPY_MAX_AGE_MS + 1)).toBe(
      undefined,
    );
    expect(store.caches.get(READY_CACHE_NAME)?.size).toBe(0);
  });
});

describe("a copy older than what the diver last saw online", () => {
  let store: ReturnType<typeof fakeStorage>;
  const path = `/ready/${TOKEN}`;
  beforeEach(async () => {
    store = fakeStorage();
    await saveReadyPage({
      storage: store.storage,
      path,
      response: page("Dock call 8:00"),
      now: NOW,
    });
  });

  it.each([
    ["a timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
    ["a throttle (429)", () => Promise.resolve(new Response("slow down", { status: 429 }))],
    ["a server error", () => Promise.resolve(new Response("oops", { status: 503 }))],
  ])("labels the held copy, and keeps it, after %s", async (_case, reply) => {
    stubSnapshotReply(reply);
    expect(
      await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW }),
    ).toBe(false);
    const served = await (await readyPageFallback(store.storage, path, NOW))?.text();
    expect(served).toContain("Dock call 8:00");
    expect(served).toContain("Newer details were seen online.");
  });

  it("serves an unlabelled copy when nothing newer was seen", async () => {
    const served = await (await readyPageFallback(store.storage, path, NOW))?.text();
    expect(served).not.toContain("Newer details were seen online.");
  });

  it("a later good snapshot replaces the copy and drops the label", async () => {
    stubSnapshotReply(async () => new Response("no", { status: 429 }));
    await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW });
    expect(
      await saveReadyPage({
        storage: store.storage,
        path,
        response: page("Dock call 7:00"),
        now: NOW,
      }),
    ).toBe(true);
    const served = await (await readyPageFallback(store.storage, path, NOW))?.text();
    expect(served).toContain("Dock call 7:00");
    expect(served).not.toContain("Newer details were seen online.");
  });

  it("escapes the notice, which is text", async () => {
    stubSnapshotReply(async () => new Response("no", { status: 429 }));
    await saveReadyPage({ storage: store.storage, path, response: livePage(), now: NOW });
    const cache = await store.storage.open(READY_CACHE_NAME);
    const key = await copyKeyOf(path);
    const kept = await cache.match(key);
    const body = JSON.parse((await kept?.text()) ?? "{}");
    await cache.put(
      key,
      new Response(JSON.stringify({ ...body, staleNotice: "<script>x</script>" }), {
        headers: kept?.headers,
      }),
    );
    const served = await (await readyPageFallback(store.storage, path, NOW))?.text();
    expect(served).not.toContain("<script>");
    expect(served).toContain("&lt;script&gt;");
  });
});
