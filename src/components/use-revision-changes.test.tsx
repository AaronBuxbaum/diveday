// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HIDDEN_REVISION_POLL_MS,
  REVISION_POLL_MS,
  useRevisionChanges,
} from "./use-revision-changes";

const fetched = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const says = (revision: unknown) =>
  fetched.mockImplementation(async () => Response.json({ revision }));
const pass = (ms = REVISION_POLL_MS) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  fetched.mockReset();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    url === "/live" ? new Response(null, { status: 204 }) : fetched(url, init),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function watching() {
  const changed = vi.fn();
  const hook = renderHook(({ url }) => useRevisionChanges({ asks: url, live: "/live" }, changed), {
    initialProps: { url: "/one" },
  });
  await pass(0);
  return { changed, ...hook };
}

describe("useRevisionChanges", () => {
  it("takes the first answer as the start, then calls once for each move", async () => {
    says(4);
    const { changed } = await watching();
    await pass();
    expect(changed).not.toHaveBeenCalled();
    says(5);
    await pass();
    await pass();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no signal", () => fetched.mockRejectedValue(new TypeError("Failed to fetch"))],
    [
      "a refusal",
      () => fetched.mockImplementation(async () => new Response(null, { status: 500 })),
    ],
    ["an answer with no number", () => says("five")],
  ])("still notices a change made during %s", async (_, breaks) => {
    says(4);
    const { changed } = await watching();
    breaks();
    await pass();
    expect(changed).not.toHaveBeenCalled();
    says(5);
    await pass();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("asks once a minute while the page is hidden, and at once when it is back", async () => {
    says(4);
    const { changed } = await watching();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fetched.mockClear();
    await pass(HIDDEN_REVISION_POLL_MS - REVISION_POLL_MS);
    expect(fetched).not.toHaveBeenCalled();
    says(5);
    await pass();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    says(6);
    visibility.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await pass(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("counts the hidden minute by the clock when the browser slows the page's timers", async () => {
    says(4);
    const { changed } = await watching();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const since = performance.now() + HIDDEN_REVISION_POLL_MS;
    vi.spyOn(performance, "now").mockReturnValue(since);
    says(5);
    await pass();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("asks nothing with no signal, and at once when it returns", async () => {
    says(4);
    const { changed } = await watching();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fetched.mockClear();
    says(5);
    await pass(HIDDEN_REVISION_POLL_MS * 2);
    expect(fetched).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    await pass(0);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("waits for a slow answer rather than asking twice", async () => {
    let answer = (_: Response) => {};
    fetched.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { changed } = await watching();
    await pass(REVISION_POLL_MS * 3);
    expect(fetched).toHaveBeenCalledTimes(1);
    answer(Response.json({ revision: 4 }));
    await pass(0);
    says(5);
    await pass();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("starts again for another departure, and stops with the part", async () => {
    says(4);
    const { changed, rerender, unmount } = await watching();
    says(9);
    rerender({ url: "/two" });
    await pass();
    expect(fetched).toHaveBeenLastCalledWith("/two", expect.anything());
    expect(changed).not.toHaveBeenCalled();
    unmount();
    fetched.mockClear();
    await pass(REVISION_POLL_MS * 2);
    expect(fetched).not.toHaveBeenCalled();
  });
});
