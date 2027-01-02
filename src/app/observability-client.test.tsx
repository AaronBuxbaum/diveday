// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Observability } from "./observability-client";

vi.mock("next/dynamic", () => ({
  default: () => () => <span data-testid="telemetry" />,
}));
vi.mock("./web-vitals-client", () => ({ WebVitals: () => null }));

const idle = vi.hoisted((): { run: null | (() => void); cancelled: boolean } => ({
  run: null,
  cancelled: false,
}));

beforeEach(() => {
  vi.useFakeTimers();
  idle.run = null;
  idle.cancelled = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("mounts the telemetry clients only once the browser is idle", async () => {
  vi.stubGlobal("requestIdleCallback", (run: () => void) => {
    idle.run = run;
    return 7;
  });
  vi.stubGlobal("cancelIdleCallback", () => {
    idle.cancelled = true;
  });
  render(<Observability />);
  expect(screen.queryAllByTestId("telemetry")).toHaveLength(0);
  await act(() => vi.advanceTimersByTime(10_000));
  expect(screen.queryAllByTestId("telemetry")).toHaveLength(0);
  act(() => idle.run?.());
  expect(screen.queryAllByTestId("telemetry")).toHaveLength(3);
});

it("gives up its idle wait when it leaves", () => {
  vi.stubGlobal("requestIdleCallback", (run: () => void) => {
    idle.run = run;
    return 7;
  });
  vi.stubGlobal("cancelIdleCallback", () => {
    idle.cancelled = true;
  });
  render(<Observability />).unmount();
  expect(idle.cancelled).toBe(true);
});

it("waits 200ms where there is no idle callback", async () => {
  vi.stubGlobal("requestIdleCallback", undefined);
  render(<Observability />);
  await act(() => vi.advanceTimersByTime(199));
  expect(screen.queryAllByTestId("telemetry")).toHaveLength(0);
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.queryAllByTestId("telemetry")).toHaveLength(3);
});
