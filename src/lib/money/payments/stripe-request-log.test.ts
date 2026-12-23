import { afterEach, expect, it, vi } from "vitest";
import { setLogSink } from "@/lib/platform/log";
import { logStripeRequestThrew } from "./stripe-request-log";

afterEach(() => {
  setLogSink(null);
  vi.restoreAllMocks();
});

function loggedCode(error: unknown): unknown {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const lines: string[] = [];
  setLogSink((line) => lines.push(line));
  logStripeRequestThrew("refund", error);
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "").errorCode;
}

const named = (name: string, extra: object = {}) =>
  Object.assign(new Error("not for the log"), { name, ...extra });

it.each([
  ["a plain thrown error by its name", named("TypeError"), "TypeError"],
  ["Stripe's own deadline as a timeout", named("Error", { code: "ETIMEDOUT" }), "TimeoutError"],
  ["another connection code by its name", named("Error", { code: "ECONNRESET" }), "Error"],
  [
    "the error Stripe wrapped, not the wrapper",
    named("StripeConnectionError", { detail: named("AbortError") }),
    "AbortError",
  ],
  [
    "a wrapped deadline as a timeout",
    named("StripeConnectionError", { detail: named("Error", { code: "ETIMEDOUT" }) }),
    "TimeoutError",
  ],
  [
    "the wrapper when its detail is only text",
    named("StripeConnectionError", { detail: "socket hang up" }),
    "StripeConnectionError",
  ],
  ["a thrown value that is no error", "socket hang up", "unknown_error"],
])("names %s", (_what, error, code) => {
  expect(loggedCode(error)).toBe(code);
});
