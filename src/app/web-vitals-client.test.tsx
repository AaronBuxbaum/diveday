// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import type { useReportWebVitals } from "next/web-vitals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { WebVitals } from "./web-vitals-client";

const reports = vi.hoisted(
  (): { callback: Parameters<typeof useReportWebVitals>[0] | undefined } => ({
    callback: undefined,
  }),
);
vi.mock("next/web-vitals", () => ({
  useReportWebVitals: (callback: Parameters<typeof useReportWebVitals>[0]) => {
    reports.callback = callback;
  },
}));

function report(name = "CLS", value = 0.1, id = "metric-1") {
  act(() =>
    reports.callback?.({
      name,
      value,
      id,
      delta: value,
      rating: "good",
      entries: [],
      navigationType: "navigate",
    }),
  );
}
async function hide() {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
}
async function show() {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
}
async function pagehide() {
  await act(() => window.dispatchEvent(new Event("pagehide")));
}

const beacon = vi.fn((_url: string, _body: Blob) => true);
beforeEach(async () => {
  beacon.mockReset().mockReturnValue(true);
  vi.stubGlobal("navigator", { sendBeacon: beacon });
  window.history.replaceState({}, "", "/shop");
  await show();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("web vitals visibility reporting", () => {
  it("retries a rejected beacon on pagehide instead of marking it sent", async () => {
    beacon.mockReturnValueOnce(false);
    render(<WebVitals />);
    report();
    await hide();
    await pagehide();
    expect(beacon).toHaveBeenCalledTimes(2);
    await pagehide();
    expect(beacon).toHaveBeenCalledTimes(2);
  });
  it("retains metrics when the beacon throws", async () => {
    beacon.mockImplementationOnce(() => {
      throw new Error("transport unavailable");
    });
    render(<WebVitals />);
    report();
    await hide();
    await pagehide();
    expect(beacon).toHaveBeenCalledTimes(2);
  });
  it("reports changed vitals after resuming without replaying identical reports", async () => {
    render(<WebVitals />);
    report();
    await hide();
    await pagehide();
    await show();
    report();
    await hide();
    expect(beacon).toHaveBeenCalledTimes(1);
    await show();
    report("CLS", 0.2);
    await hide();
    await pagehide();
    expect(beacon).toHaveBeenCalledTimes(2);
  });
  it("accepts a new metric identity after a bfcache restore even at the same value", async () => {
    render(<WebVitals />);
    report();
    await hide();
    await show();
    report("CLS", 0.1, "metric-restored");
    await hide();
    expect(beacon).toHaveBeenCalledTimes(2);
  });
  it("sends no empty report and removes listeners on unmount", async () => {
    const view = render(<WebVitals />);
    await hide();
    await pagehide();
    expect(beacon).not.toHaveBeenCalled();
    report();
    view.unmount();
    await hide();
    await pagehide();
    expect(beacon).not.toHaveBeenCalled();
  });
});

async function payload(index = 0) {
  const blob = instance(beacon.mock.calls[index]?.[1], Blob);
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
  return JSON.parse(text);
}

it("only sends updated metrics after resume, preserving the redacted entry route", async () => {
  window.history.replaceState({}, "", "/ready/secret-token?token=also-secret");
  render(<WebVitals />);
  report("CLS", 0.1);
  report("LCP", 1000, "lcp-1");
  await hide();
  const first = await payload();
  expect(JSON.stringify(first)).not.toContain("secret");
  expect(first.metrics).toHaveLength(2);
  await show();
  window.history.replaceState({}, "", "/shop/new-route");
  report("CLS", 0.2);
  await hide();
  expect(await payload(1)).toEqual({
    url: first.url,
    navigationType: "navigate",
    metrics: [{ name: "CLS", value: 0.2 }],
  });
});
