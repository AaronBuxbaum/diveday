import { beforeEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "@/lib/boarding/offline-manifests";

vi.mock("@/features/boarding/offline", () => ({
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  listOfflineManifests: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn(),
  saveOfflineManifest: vi.fn(),
  syncOfflineManifest: vi.fn(),
  wipeOfflineMedicalAlerts: vi.fn(),
}));

const SHELL = "/offline-manifest";
const SHELL_URL = `https://dive.day${SHELL}`;

const shellPage = (build: string | null, body: string) =>
  `<html><head>${build ? `<meta name="diveday-build" content="${build}">` : ""}</head><body>${body}</body></html>`;

const listeners = new Map<string, (event: unknown) => void>();
const stores = new Map<string, Map<string, Response>>();
const fetchMock = vi.fn<(request: unknown) => Promise<Response>>();

const cacheStorage = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      put: async (key: string, response: Response) => {
        store.set(key, response);
      },
    };
  },
  match: async (key: string) =>
    [...stores.values()].map((store) => store.get(key)?.clone()).find(Boolean),
};

async function startWorker(build: { id: string; assets: string[] } | null) {
  vi.resetModules();
  listeners.clear();
  vi.stubGlobal("self", {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, listener);
    },
    registration: { scope: "https://dive.day/" },
    location: new URL("https://dive.day/"),
  });
  vi.stubGlobal("caches", cacheStorage);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("__OFFLINE_SHELL_BUILD__", build);
  await import("./manifest-sw");
  const suffix = build ? `-${build.id}` : "";
  stores.set(
    `diveday-offline-manifest-shell-${OFFLINE_MANIFEST_SHELL_VERSION}${suffix}`,
    new Map([[SHELL, new Response(shellPage(build?.id ?? null, "saved at install"))]]),
  );
}

async function visitShell(): Promise<string | undefined> {
  const waits: Promise<unknown>[] = [];
  let responded: Promise<Response> | undefined;
  listeners.get("fetch")?.({
    request: { url: SHELL_URL, method: "GET", mode: "navigate" },
    respondWith: (promise: Promise<Response>) => {
      responded = promise;
    },
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
  });
  const shown = await (await responded)?.text();
  await Promise.all(waits);
  return shown;
}

const savedShell = async () => (await cacheStorage.match(SHELL))?.text();

beforeEach(() => {
  stores.clear();
  fetchMock.mockReset();
});

describe("a live visit to the offline manifest", () => {
  const build = { id: "build-1", assets: ["/_next/static/chunks/a.js"] };

  it.each([
    ["a newer build", "build-2"],
    ["no build", null],
  ])("shows a page naming %s but keeps the saved shell its chunks belong to", async (_, served) => {
    await startWorker(build);
    fetchMock.mockResolvedValue(new Response(shellPage(served, "live")));

    expect(await visitShell()).toBe(shellPage(served, "live"));
    expect(await savedShell()).toBe(shellPage("build-1", "saved at install"));
  });

  it("opens the saved shell offline after a visit that crossed a deploy", async () => {
    await startWorker(build);
    fetchMock.mockResolvedValueOnce(new Response(shellPage("build-2", "live")));
    await visitShell();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    expect(await visitShell()).toBe(shellPage("build-1", "saved at install"));
  });

  it("saves a page from this worker's own build", async () => {
    await startWorker(build);
    fetchMock.mockResolvedValue(new Response(shellPage("build-1", "live")));

    expect(await visitShell()).toBe(shellPage("build-1", "live"));
    expect(await savedShell()).toBe(shellPage("build-1", "live"));
  });

  it("saves the page unchecked when the worker has no build list", async () => {
    await startWorker(null);
    fetchMock.mockResolvedValue(new Response(shellPage(null, "live")));

    await visitShell();
    expect(await savedShell()).toBe(shellPage(null, "live"));
  });
});
