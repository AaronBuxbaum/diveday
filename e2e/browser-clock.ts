import type { BrowserContext, Worker } from "@playwright/test";

/**
 * The cookie the browser clock follows when a spec has moved the server's
 * clock (the `clock` fixture, `e2e/fixtures.ts`; `scripts/simulate-day/day.spec.ts`).
 * Absent, the browser stays on the frozen clock the fleet boots at.
 */
export const BROWSER_CLOCK_COOKIE = "diveday_sim_clock";

/** The global a spec sets in a worker whose clock it moves itself; the pin leaves that worker alone. */
export const SPEC_WORKER_CLOCK = "__diveDayTestClock";

/** Runs in the page or the worker, so it can close over nothing. */
function pinClock({
  cookie,
  fallbackIso,
  specClock,
}: {
  cookie: string;
  fallbackIso: string;
  specClock: string;
}): void {
  if (specClock in globalThis) return;
  const cookies = typeof document === "undefined" ? "" : document.cookie;
  const match = cookies.match(new RegExp(`(?:^|; )${cookie}=([^;]+)`));
  const fixed = new Date(match ? decodeURIComponent(match[1]) : fallbackIso).getTime();
  globalThis.Date = new Proxy(Date, {
    construct: (target, args) => Reflect.construct(target, args.length === 0 ? [fixed] : args),
    get: (target, prop, receiver) =>
      prop === "now" ? () => fixed : Reflect.get(target, prop, receiver),
  });
}

/**
 * Pin the browser clock in an init script, before the first navigation of every page. Only argless
 * `new Date()` and `Date.now()` are pinned; real timers are left alone. The cookie is read at
 * document start, so moving the clock is one cookie write and the next navigation sees it.
 *
 * The offline worker is pinned too: on the real date it deletes the saved copies as long expired.
 * One that closes before its pin lands has no copies left to open.
 */
export async function pinBrowserClock(context: BrowserContext, fallback: string): Promise<void> {
  const clock = {
    cookie: BROWSER_CLOCK_COOKIE,
    fallbackIso: fallback,
    specClock: SPEC_WORKER_CLOCK,
  };
  const pinWorker = (worker: Worker) => worker.evaluate(pinClock, clock).catch(() => {});
  context.on("serviceworker", pinWorker);
  await Promise.all(context.serviceWorkers().map(pinWorker));
  await context.addInitScript(pinClock, clock);
}
