// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useKeptFresh } from "./use-kept-fresh";

const clock = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowMs: () => clock.ms,
}));

const EVERY_MS = 300_000;
const LEAST_GAP_MS = 90_000;

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}
function showPage(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}
const reconnect = () => window.dispatchEvent(new Event("online"));
const settle = () => vi.advanceTimersByTimeAsync(0);

async function open(answer: () => Promise<number | null>) {
  const refresh = vi.fn((_opening: boolean) => answer());
  const hook = renderHook(() =>
    useKeptFresh(refresh, { everyMs: EVERY_MS, leastGapMs: LEAST_GAP_MS }),
  );
  await settle();
  return { refresh, ...hook };
}

beforeEach(() => {
  vi.useFakeTimers();
  clock.ms = 1_000_000;
  setOnline(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setOnline(true);
});

it("runs as it opens, and says so only then", async () => {
  const { refresh } = await open(async () => null);
  reconnect();
  expect(refresh.mock.calls).toEqual([[true], [false]]);
});

it("holds a return or a reconnect until the gap after a finished run has passed", async () => {
  const { refresh } = await open(async () => clock.ms);
  clock.ms += LEAST_GAP_MS - 1;
  reconnect();
  showPage("visible");
  expect(refresh).toHaveBeenCalledTimes(1);
  clock.ms += 1;
  showPage("hidden");
  expect(refresh).toHaveBeenCalledTimes(1);
  showPage("visible");
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("takes a clock set backwards as a gap that has passed", async () => {
  const { refresh } = await open(async () => clock.ms);
  clock.ms -= 1;
  reconnect();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("keeps the last finish when a later run fails, and runs again after a rejection", async () => {
  const answers = [async () => clock.ms, () => Promise.reject(new Error("no")), async () => null];
  const { refresh } = await open(() => answers.shift()?.() ?? Promise.resolve(null));
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(refresh).toHaveBeenCalledTimes(2);
  reconnect();
  expect(refresh).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("runs on its interval only while the page is on screen and has signal", async () => {
  const { refresh } = await open(async () => clock.ms);
  showPage("hidden");
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  setOnline(false);
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
  setOnline(true);
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("never runs two at once, and stops when it leaves", async () => {
  const { refresh, unmount } = await open(() => new Promise(() => {}));
  reconnect();
  expect(refresh).toHaveBeenCalledTimes(1);
  unmount();

  const second = await open(async () => null);
  second.unmount();
  reconnect();
  showPage("visible");
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(second.refresh).toHaveBeenCalledTimes(1);
});
