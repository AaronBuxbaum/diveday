"use client";

import { abortAfter } from "@/lib/platform/deadline";
import { fieldOf } from "@/lib/platform/unknown-value";

// Shared so overlapping callers never start a second register/cache round trip.
let primeInFlight: Promise<void> | null = null;

const SHELL_CACHE_ACK_TIMEOUT_MS = 10_000;

function askWorker(
  worker: ServiceWorker,
  type: string,
  timeoutMs: number,
): Promise<{ answer: unknown } | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const { controller, cancel } = abortAfter(timeoutMs);
    const settle = (reply: { answer: unknown } | null) => {
      cancel();
      channel.port1.close();
      resolve(reply);
    };
    controller.signal.addEventListener("abort", () => settle(null));
    channel.port1.onmessage = (event) => settle({ answer: event.data });
    worker.postMessage({ type }, [channel.port2]);
  });
}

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
      const reply = await askWorker(
        active,
        "CACHE_OFFLINE_MANIFEST_SHELL",
        SHELL_CACHE_ACK_TIMEOUT_MS,
      );
      if (!reply) throw new Error("The offline shell didn't confirm it was ready in time");
      if (!fieldOf(reply.answer, "ok"))
        throw new Error(
          String(fieldOf(reply.answer, "error") ?? "Offline shell could not be cached"),
        );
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
  const reply = await askWorker(active, "GET_SHELL_VERSION", SHELL_VERSION_ACK_TIMEOUT_MS);
  const version = fieldOf(reply?.answer, "version");
  return typeof version === "string" ? version : null;
}
