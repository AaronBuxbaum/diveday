// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { REVISION_POLL_MS, useRevisionChanges } from "./use-revision-changes";

const sockets: FakeSocket[] = [];
class FakeSocket {
  onopen = () => {};
  onclose = () => {};
  onmessage = (_: { data: string }) => {};
  constructor() {
    sockets.push(this);
  }
  send() {}
  close() {}
  says(message: object) {
    act(() => this.onmessage({ data: JSON.stringify(message) }));
  }
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("re-reads once requests get through again, when the re-read a live event asked for was lost", async () => {
  let through = true;
  let server = 4;
  let shown = 4;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/live")
      return Response.json({ path: "/event/realtime", protocols: [], subscribe: "{}" });
    if (!through) throw new TypeError("Failed to fetch");
    return Response.json({ revision: server });
  });
  // The page's own re-read travels the same way the asks do.
  const reread = () => {
    if (through) shown = server;
  };
  renderHook(() => useRevisionChanges({ asks: "/asks", live: "/live" }, reread));
  await pass(0);
  const socket = sockets.at(-1);
  socket?.says({ type: "subscribe_success" });
  await pass(REVISION_POLL_MS);
  through = false;
  server = 5;
  socket?.says({ type: "data", event: [JSON.stringify({ revision: 5 })] });
  await pass(1_000);
  through = true;
  await pass(240_000);
  expect(shown).toBe(5);
});
