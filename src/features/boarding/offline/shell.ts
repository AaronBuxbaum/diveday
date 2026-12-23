"use client";

// Shared so overlapping callers never start a second register/cache round trip.
let primeInFlight: Promise<void> | null = null;

const SHELL_CACHE_ACK_TIMEOUT_MS = 10_000;

export function primeOfflineManifestShell(): Promise<void> {
  if (!primeInFlight) {
    primeInFlight = (async () => {
      if (!("serviceWorker" in navigator))
        throw new Error("This browser does not support offline mode");
      const registration = await navigator.serviceWorker.register("/manifest-sw.js", {
        scope: "/",
      });
      await navigator.serviceWorker.ready;
      const active = registration.active;
      if (!active) throw new Error("This browser does not support offline mode");
      // Wait for the worker's confirmation: an active worker can still fail to cache, and a save must not
      // announce "up to date" then.
      await new Promise<void>((resolve, reject) => {
        const channel = new MessageChannel();
        // allow-effects: over the limit when the rule was set
        const timeout = setTimeout(() => {
          channel.port1.close();
          reject(new Error("The offline shell didn't confirm it was ready in time"));
        }, SHELL_CACHE_ACK_TIMEOUT_MS);
        channel.port1.onmessage = (event) => {
          clearTimeout(timeout);
          channel.port1.close();
          if (event.data?.ok) resolve();
          else reject(new Error(event.data?.error ?? "Offline shell could not be cached"));
        };
        active.postMessage({ type: "CACHE_OFFLINE_MANIFEST_SHELL" }, [channel.port2]);
      });
    })().finally(() => {
      primeInFlight = null;
    });
  }
  return primeInFlight;
}

const SHELL_VERSION_ACK_TIMEOUT_MS = 3_000;

/**
 * The active worker's last installed shell version, or null when there is nothing to compare: no worker,
 * none active, or no timely answer.
 */
export async function getActiveOfflineShellVersion(): Promise<string | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const active = registration?.active;
  if (!active) return null;
  return new Promise<string | null>((resolve) => {
    const channel = new MessageChannel();
    // allow-effects: over the limit when the rule was set
    const timeout = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, SHELL_VERSION_ACK_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(typeof event.data?.version === "string" ? event.data.version : null);
    };
    active.postMessage({ type: "GET_SHELL_VERSION" }, [channel.port2]);
  });
}
