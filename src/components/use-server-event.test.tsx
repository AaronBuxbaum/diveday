// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useServerEvent } from "./use-server-event";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useServerEvent", () => {
  it("hears the named event, and closes the stream with the part", () => {
    const opened: { url: string; closed: boolean; events: EventTarget }[] = [];
    class Stream extends EventTarget {
      private readonly record;
      constructor(url: string) {
        super();
        this.record = { url, closed: false, events: this };
        opened.push(this.record);
      }
      close() {
        this.record.closed = true;
      }
    }
    vi.stubGlobal("EventSource", Stream);
    const heard = vi.fn();
    const { unmount } = renderHook(() => useServerEvent("/events", "changed", heard));
    const [stream] = opened;
    stream.events.dispatchEvent(new Event("other"));
    expect(heard).not.toHaveBeenCalled();
    stream.events.dispatchEvent(new Event("changed"));
    expect(heard).toHaveBeenCalledTimes(1);
    unmount();
    stream.events.dispatchEvent(new Event("changed"));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([expect.objectContaining({ url: "/events", closed: true })]);
  });

  it("does without in a browser that has no event streams", () => {
    vi.stubGlobal("EventSource", undefined);
    expect(() => renderHook(() => useServerEvent("/events", "changed", vi.fn()))).not.toThrow();
  });
});
