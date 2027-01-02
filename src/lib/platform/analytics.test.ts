import { afterEach, expect, it, vi } from "vitest";
import { trackEvent } from "./analytics";
import { setLogSink } from "./log";

afterEach(() => {
  setLogSink(null);
  vi.restoreAllMocks();
});

it("writes one log line, named for the event and carrying its properties alone", () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const lines: unknown[] = [];
  setLogSink((line) => lines.push(JSON.parse(line)));
  trackEvent({ name: "booking_completed", source: "diver", partySize: 2 });
  expect(lines).toEqual([
    {
      time: expect.any(String),
      level: "info",
      event: "product.booking_completed",
      source: "diver",
      partySize: 2,
    },
  ]);
});
