import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveOfflineShellVersion, primeOfflineManifestShell } from "./shell";

type Reply = Record<string, unknown> | null;

/** A service worker that answers every message on its port with `reply` (or stays silent). */
function workerAnswering(reply: Reply) {
  const postMessage = vi.fn((_message: unknown, [port]: MessagePort[]) => {
    if (reply) port.postMessage(reply);
  });
  const active = { postMessage };
  const registration = { active };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      register: vi.fn(async () => registration),
      getRegistration: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
  });
  return postMessage;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("primeOfflineManifestShell", () => {
  it("refuses on a browser with no service worker, so no save claims to be offline-ready", async () => {
    vi.stubGlobal("navigator", {});
    await expect(primeOfflineManifestShell()).rejects.toThrow(/offline mode/);
  });

  it("resolves only once the worker confirms the shell is cached", async () => {
    const postMessage = workerAnswering({ ok: true });
    await expect(primeOfflineManifestShell()).resolves.toBeUndefined();
    expect(postMessage.mock.calls[0][0]).toEqual({ type: "CACHE_OFFLINE_MANIFEST_SHELL" });
  });

  it("rejects with the worker's own reason when caching failed", async () => {
    workerAnswering({ ok: false, error: "quota" });
    await expect(primeOfflineManifestShell()).rejects.toThrow("quota");
  });

  it("shares one round trip between overlapping callers", async () => {
    const postMessage = workerAnswering({ ok: true });
    const first = primeOfflineManifestShell();
    const second = primeOfflineManifestShell();
    expect(second).toBe(first);
    await first;
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});

describe("getActiveOfflineShellVersion", () => {
  it("is null with no service worker support", async () => {
    vi.stubGlobal("navigator", {});
    await expect(getActiveOfflineShellVersion()).resolves.toBeNull();
  });

  it("reads the version the active worker reports", async () => {
    workerAnswering({ version: "shell-7" });
    await expect(getActiveOfflineShellVersion()).resolves.toBe("shell-7");
  });

  it("is null, not an error, when the worker never answers", async () => {
    vi.useFakeTimers();
    workerAnswering(null);
    const version = getActiveOfflineShellVersion();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(version).resolves.toBeNull();
  });
});
