import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FORGET_ANSWER_TIMEOUT_MS,
  forgetReadyPageCopy,
  forgetThisReadyPage,
  keepReadyPageOnDevice,
  parseReadySnapshot,
  READY_CACHE_NAME,
  READY_FORGOTTEN_CACHE_NAME,
  readyCopyKeepUntil,
  readyCopyKey,
  readyPathHash,
  readySnapshotPath,
} from "./ready-offline";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Security review of layer 8, D2: the phone's copy ends with the trip, not two weeks on. */
describe("readyCopyKeepUntil", () => {
  it("is a day after the boat is due back, or after it leaves when no return is set", () => {
    const startsAt = new Date("2026-10-20T13:00:00Z");
    const endsAt = new Date("2026-10-20T17:00:00Z");
    expect(readyCopyKeepUntil({ startsAt, endsAt })).toBe(endsAt.getTime() + DAY_MS);
    expect(readyCopyKeepUntil({ startsAt, endsAt: null })).toBe(startsAt.getTime() + DAY_MS);
  });
});

/**
 * **"Remove saved copy", and every staff sign-out**: the copy's
 * cache goes, and so does the diver's `/ready/` registration (first, so no
 * save lands after the delete), so nothing on this browser keeps the page
 * again until the link is next opened. The staff
 * worker at `/` is left alone: it holds the crew's offline manifests.
 */
describe("forgetReadyPageCopy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("deletes the copy and unregisters the diver's worker, never the staff one", async () => {
    const deleted: string[] = [];
    const unregistered: string[] = [];
    const registration = (scope: string) => ({
      scope,
      unregister: async () => {
        unregistered.push(scope);
        return true;
      },
    });
    vi.stubGlobal("caches", {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistrations: async () => [
          registration("https://dive.day/"),
          registration("https://dive.day/ready/"),
        ],
      },
    });

    expect(await forgetReadyPageCopy()).toBe(true);
    expect(deleted).toEqual([READY_CACHE_NAME, READY_FORGOTTEN_CACHE_NAME]);
    expect(unregistered).toEqual(["https://dive.day/ready/"]);
  });

  it("unregisters the diver's worker before it deletes the copy", async () => {
    const steps: string[] = [];
    vi.stubGlobal("caches", {
      delete: async () => {
        steps.push("delete");
        return true;
      },
    });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistrations: async () => [
          {
            scope: "https://dive.day/ready/",
            unregister: async () => {
              steps.push("unregister");
              return true;
            },
          },
        ],
      },
    });
    await forgetReadyPageCopy();
    // Security review 2, N2: another tab's save cannot land after the delete.
    expect(steps).toEqual(["unregister", "delete", "delete"]);
  });

  it("answers false, and throws nothing, when the cache cannot be deleted", async () => {
    const unregister = vi.fn(async () => true);
    vi.stubGlobal("caches", { delete: () => Promise.reject(new Error("quota")) });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistrations: async () => [{ scope: "https://dive.day/ready/", unregister }],
      },
    });
    expect(await forgetReadyPageCopy()).toBe(false);
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it("still tries every /ready/ worker and deletes the copy, but reports an unregister failure", async () => {
    const deleted: string[] = [];
    const second = vi.fn(async () => true);
    vi.stubGlobal("caches", {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistrations: async () => [
          { scope: "https://dive.day/ready/", unregister: () => Promise.reject(new Error("busy")) },
          { scope: "https://dive.day/ready/", unregister: second },
        ],
      },
    });
    expect(await forgetReadyPageCopy()).toBe(false);
    expect(second).toHaveBeenCalledTimes(1);
    expect(deleted).toEqual([READY_CACHE_NAME, READY_FORGOTTEN_CACHE_NAME]);
  });

  it("deletes the copy but reports when registrations cannot be read", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    vi.stubGlobal("navigator", {
      serviceWorker: { getRegistrations: () => Promise.reject(new Error("insecure")) },
    });
    expect(await forgetReadyPageCopy()).toBe(false);
    expect(deleted).toEqual([READY_CACHE_NAME, READY_FORGOTTEN_CACHE_NAME]);
  });

  it("answers true when there was no worker to unregister", async () => {
    vi.stubGlobal("caches", { delete: async () => true });
    vi.stubGlobal("navigator", {});
    expect(await forgetReadyPageCopy()).toBe(true);
    vi.stubGlobal("navigator", undefined);
    expect(await forgetReadyPageCopy()).toBe(true);
  });

  it("answers false, and throws nothing, in a browser with no Cache Storage", async () => {
    vi.stubGlobal("caches", undefined);
    vi.stubGlobal("navigator", {});
    expect(await forgetReadyPageCopy()).toBe(false);
  });
});

/**
 * **The cancelled landing tells the worker**: a self-cancel's redirect is not a navigation the
 * worker sees, so the card asks it to forget this page's copy.
 */
describe("forgetThisReadyPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the worker controlling this page to forget its copy, and says what it answered", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("navigator", {
      serviceWorker: {
        controller: {
          postMessage: (data: unknown, [port]: MessagePort[]) => {
            posted.push(data);
            port?.postMessage({ ok: true });
          },
        },
      },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect(posted).toEqual([{ type: "FORGET_READY_PAGE" }]);
  });

  it("reaches the diver's registration when the page is not controlled yet", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("navigator", {
      serviceWorker: {
        controller: null,
        getRegistration: async (scope: string) => ({
          active: {
            postMessage: (data: unknown, [port]: MessagePort[]) => {
              posted.push([scope, data]);
              port?.postMessage({ ok: true });
            },
          },
        }),
      },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect(posted).toEqual([["/ready/", { type: "FORGET_READY_PAGE" }]]);
  });

  /** A fake Cache Storage holding each booking's kept copy under its own key. */
  async function storageWith(paths: string[]) {
    const keyToPath = new Map<string, string>();
    for (const path of paths) keyToPath.set(readyCopyKey(await readyPathHash(path)), path);
    const entries = new Map<string, Response>(paths.map((path) => [path, new Response("copy")]));
    const cache = {
      delete: async (key: string) => {
        const path = keyToPath.get(key);
        return path ? entries.delete(path) : false;
      },
    };
    const deletedCaches: string[] = [];
    vi.stubGlobal("caches", {
      open: async () => cache,
      delete: async (name: string) => {
        deletedCaches.push(name);
        return true;
      },
    });
    return { entries, deletedCaches };
  }

  function stubPage(path: string) {
    vi.stubGlobal("location", { pathname: path });
    vi.stubGlobal("window", { location: { pathname: path } });
  }

  it("drops only this page's copy when no worker exists, and never the whole cache", async () => {
    stubPage("/ready/mine");
    const { entries, deletedCaches } = await storageWith(["/ready/mine", "/ready/other"]);
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: null, getRegistration: async () => undefined },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect([...entries.keys()]).toEqual(["/ready/other"]);
    expect(deletedCaches).toEqual([]);
  });

  it("leaves another booking's copy alone when this page has none", async () => {
    stubPage("/ready/mine");
    const { entries, deletedCaches } = await storageWith(["/ready/other"]);
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: null, getRegistration: async () => undefined },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect([...entries.keys()]).toEqual(["/ready/other"]);
    expect(deletedCaches).toEqual([]);
  });

  it("still drops this page's copy when the registration cannot be read", async () => {
    stubPage("/ready/mine");
    const { entries } = await storageWith(["/ready/mine"]);
    vi.stubGlobal("navigator", {
      serviceWorker: {
        controller: null,
        getRegistration: async () => {
          throw new Error("no registration");
        },
      },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect(entries.size).toBe(0);
  });

  it("drops this page's copy when the worker never answers", async () => {
    vi.useFakeTimers();
    try {
      stubPage("/ready/mine");
      const { entries } = await storageWith(["/ready/mine", "/ready/other"]);
      vi.stubGlobal("navigator", {
        serviceWorker: { controller: { postMessage: () => undefined } },
      });
      const pending = forgetThisReadyPage();
      await vi.advanceTimersByTimeAsync(FORGET_ANSWER_TIMEOUT_MS);
      expect(await pending).toBe(true);
      expect([...entries.keys()]).toEqual(["/ready/other"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops this page's own copy when the worker answers that it could not forget", async () => {
    stubPage("/ready/mine");
    const { entries, deletedCaches } = await storageWith(["/ready/mine"]);
    vi.stubGlobal("navigator", {
      serviceWorker: {
        controller: {
          postMessage: (_: unknown, [port]: MessagePort[]) => port?.postMessage({ ok: false }),
        },
      },
    });
    expect(await forgetThisReadyPage()).toBe(true);
    expect(entries.size).toBe(0);
    expect(deletedCaches).toEqual([]);
  });

  it("answers false with no worker and no Cache Storage, since nothing was removed", async () => {
    stubPage("/ready/mine");
    vi.stubGlobal("caches", undefined);
    vi.stubGlobal("navigator", undefined);
    expect(await forgetThisReadyPage()).toBe(false);
    vi.stubGlobal("caches", null);
    expect(await forgetThisReadyPage()).toBe(false);
  });

  it("answers false when neither the worker nor the page could remove the copy", async () => {
    stubPage("/ready/mine");
    vi.stubGlobal("caches", {
      open: async () => {
        throw new Error("storage unavailable");
      },
    });
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: null, getRegistration: async () => undefined },
    });
    expect(await forgetThisReadyPage()).toBe(false);
  });
});

describe("keepReadyPageOnDevice", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const answering = (ok: unknown) => ({
    postMessage: vi.fn((_: unknown, [port]: MessagePort[]) => port?.postMessage({ ok })),
  });
  const stubRegistration = (registration: object) => {
    const register = vi.fn(async () => registration);
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    return register;
  };
  /** A worker still starting, which reports each state it is given. */
  function startingWorker(ok: unknown) {
    const worker = Object.assign(new EventTarget(), answering(ok), { state: "installing" });
    const reach = (state: string) => {
      worker.state = state;
      worker.dispatchEvent(new Event("statechange"));
    };
    return { worker, reach };
  }

  it("asks the diver's own worker to keep the page, and passes on its answer", async () => {
    const active = answering(true);
    const register = stubRegistration({ active });
    expect(await keepReadyPageOnDevice()).toBe(true);
    expect(register).toHaveBeenCalledWith("/manifest-sw.js", { scope: "/ready/" });
    expect(active.postMessage).toHaveBeenCalledWith({ type: "KEEP_READY_PAGE" }, [
      expect.anything(),
    ]);
    stubRegistration({ active: answering(false) });
    expect(await keepReadyPageOnDevice()).toBe(false);
  });

  it("answers false with no worker to ask, and when registering fails", async () => {
    vi.stubGlobal("navigator", {});
    expect(await keepReadyPageOnDevice()).toBe(false);
    vi.stubGlobal("navigator", undefined);
    expect(await keepReadyPageOnDevice()).toBe(false);
    stubRegistration({ active: null, installing: null, waiting: null });
    expect(await keepReadyPageOnDevice()).toBe(false);
    vi.stubGlobal("navigator", {
      serviceWorker: { register: () => Promise.reject(new Error("insecure")) },
    });
    expect(await keepReadyPageOnDevice()).toBe(false);
  });

  it.each(["installing", "waiting"])("waits for an %s worker to start", async (slot) => {
    vi.useFakeTimers();
    const { worker, reach } = startingWorker(true);
    stubRegistration({ active: null, installing: null, waiting: null, [slot]: worker });
    const kept = keepReadyPageOnDevice();
    await vi.advanceTimersByTimeAsync(0);
    reach("installed");
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.postMessage).not.toHaveBeenCalled();
    reach("activated");
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(await kept).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up on a worker that is replaced before it starts", async () => {
    vi.useFakeTimers();
    const { worker, reach } = startingWorker(true);
    stubRegistration({ active: null, installing: worker });
    const kept = keepReadyPageOnDevice();
    await vi.advanceTimersByTimeAsync(0);
    reach("redundant");
    expect(vi.getTimerCount()).toBe(0);
    expect(await kept).toBe(false);
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it("gives up on a worker that never starts, and on one that never answers", async () => {
    vi.useFakeTimers();
    const { worker } = startingWorker(true);
    const silent = { postMessage: vi.fn() };
    for (const registration of [{ active: null, installing: worker }, { active: silent }]) {
      stubRegistration(registration);
      const kept = keepReadyPageOnDevice();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await kept).toBe(false);
    }
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(silent.postMessage).toHaveBeenCalledTimes(1);
  });
});

describe("readyPathHash", () => {
  it("is the path's plain SHA-256, two hex digits a byte", async () => {
    expect(await readyPathHash("/ready/mine")).toBe(
      "68de899e0ae851171a1d0c4c4d0ef2afd60d519ddbbed529c3e402e20b5ef2ec",
    );
  });
});

describe("readySnapshotPath", () => {
  it("is the readiness path with one fixed segment, so it binds to the same token", () => {
    expect(readySnapshotPath(`/ready/${"A".repeat(43)}`)).toBe(`/ready/${"A".repeat(43)}/offline`);
  });
});

describe("parseReadySnapshot", () => {
  const good = {
    generatedAt: 1_800_000_000_000,
    keepUntil: 1_800_086_400_000,
    saved: "<p>saved</p>",
    unverified: "<p>unverified</p>",
    rollback: "<p>rollback</p>",
    staleNotice: "older",
  };

  it("takes a whole snapshot and drops anything beyond the five fields", () => {
    expect(parseReadySnapshot({ ...good, token: "x", extra: 1 })).toEqual(good);
  });

  it.each([
    ["null", null],
    ["a string", "{}"],
    ["a missing document", { ...good, rollback: undefined }],
    ["a missing stale notice", { ...good, staleNotice: undefined }],
    ["a document that is not text", { ...good, saved: { html: "x" } }],
    ["a fractional instant", { ...good, generatedAt: 1.5 }],
    ["a text instant", { ...good, keepUntil: "1800086400000" }],
    ["a zero server time", { ...good, generatedAt: 0 }],
    ["an unsafe instant", { ...good, keepUntil: Number.MAX_SAFE_INTEGER + 2 }],
  ])("refuses %s", (_case, value) => {
    expect(parseReadySnapshot(value)).toBeNull();
  });
});
