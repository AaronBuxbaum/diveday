// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKUP_POLL_MS, REVISION_POLL_MS, useRevisionChanges } from "./use-revision-changes";

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen = () => {};
  onclose = () => {};
  onmessage = (_: { data: string }) => {};
  sent: string[] = [];
  closed = false;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.closed = true;
  }
  says(message: object) {
    act(() => this.onmessage({ data: JSON.stringify(message) }));
  }
}

const TICKET = { path: "/event/realtime", protocols: ["ws", "header-x"], subscribe: "{sub}" };
const asked = vi.fn<(url: string) => void>();
let revision = 4;
let ticket: () => Response = () => Response.json(TICKET);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const moved = (to: number) => ({ type: "data", event: [JSON.stringify({ revision: to })] });
const latest = () => {
  const socket = FakeSocket.all.at(-1);
  if (!socket) throw new Error("expected a live connection");
  return socket;
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  revision = 4;
  ticket = () => Response.json(TICKET);
  asked.mockReset();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", async (url: string) => {
    asked(url);
    return url === "/live" ? ticket() : Response.json({ revision });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const asks = () => asked.mock.calls.filter(([url]) => url === "/asks").length;

async function watching() {
  const changed = vi.fn();
  const hook = renderHook(() => useRevisionChanges({ asks: "/asks", live: "/live" }, changed));
  await pass(0);
  return { changed, ...hook };
}

async function listening() {
  const hook = await watching();
  const socket = latest();
  act(() => socket.onopen());
  socket.says({ type: "subscribe_success" });
  await pass(0);
  return { ...hook, socket };
}

describe("hearing changes live", () => {
  it("opens with the pass it was given, and hears a change at once", async () => {
    const { changed, socket } = await listening();
    expect(socket.url).toBe("ws://localhost:3000/event/realtime");
    expect(socket.protocols).toEqual(TICKET.protocols);
    expect(socket.sent).toEqual([TICKET.subscribe]);
    socket.says(moved(5));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("counts a change once when it is heard live and then asked for", async () => {
    const { changed, socket } = await listening();
    revision = 5;
    socket.says(moved(5));
    await pass(BACKUP_POLL_MS);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(socket.closed).toBe(false);
  });

  it("asks twice a minute while listening, and every five seconds once the connection drops", async () => {
    const { socket } = await listening();
    asked.mockClear();
    await pass(BACKUP_POLL_MS);
    expect(asks()).toBe(1);
    act(() => socket.onclose());
    ticket = () => new Response(null, { status: 503 });
    asked.mockClear();
    await pass(REVISION_POLL_MS * 3);
    expect(asks()).toBe(3);
  });

  it("stops trusting a connection that missed a change", async () => {
    const { changed, socket } = await listening();
    revision = 5;
    await pass(BACKUP_POLL_MS);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(socket.closed).toBe(true);
    await pass(2_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("reads once it is listening, so a change made while it connected is not missed", async () => {
    const { changed } = await watching();
    revision = 5;
    latest().says({ type: "subscribe_success" });
    await pass(0);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("gives up on a connection that has gone silent, and keeps one that says it is alive", async () => {
    const { socket } = await listening();
    await pass(100_000);
    socket.says({ type: "ka" });
    await pass(100_000);
    expect(socket.closed).toBe(false);
    await pass(60_000);
    expect(socket.closed).toBe(true);
  });

  it.each([
    ["a refusal to subscribe", { type: "subscribe_error" }],
    ["an error", { type: "error" }],
  ])("tries again after %s, and keeps asking meanwhile", async (_, refusal) => {
    const { changed } = await watching();
    const socket = latest();
    socket.says(refusal);
    expect(socket.closed).toBe(true);
    revision = 5;
    await pass(REVISION_POLL_MS);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it("asks for a pass once where no live service is set up", async () => {
    ticket = () => new Response(null, { status: 204 });
    const { changed } = await watching();
    revision = 5;
    await pass(REVISION_POLL_MS * 20);
    expect(asked.mock.calls.filter(([url]) => url === "/live")).toHaveLength(1);
    expect(FakeSocket.all).toHaveLength(0);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("waits longer after each failure, and tries at once when signal returns", async () => {
    ticket = () => new Response(null, { status: 503 });
    await watching();
    await pass(600_000);
    const tries = asked.mock.calls.filter(([url]) => url === "/live").length;
    expect(tries).toBeLessThan(30);
    ticket = () => Response.json(TICKET);
    act(() => void window.dispatchEvent(new Event("online")));
    await pass(0);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("closes with the part", async () => {
    const { socket, unmount } = await listening();
    unmount();
    expect(socket.closed).toBe(true);
    await pass(120_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
