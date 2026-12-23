// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencyCheckQuery } from "@/lib/certifications/agency-check";
import {
  CHECK_REQUEST_TYPE,
  CHECK_RESULT_TYPE,
  EXTENSION_MESSAGE_SOURCE,
  HELLO_REQUEST_TYPE,
  MIN_EXTENSION_VERSION,
  PAGE_MESSAGE_SOURCE,
} from "@/lib/certifications/cert-check-extension";
import { record } from "@/test/narrow";
import { requestAgencyPage, requestElearningPage } from "./useCertCheckExtension";

const listening: Array<() => void> = [];

type Answer = (type: string) => Record<string, unknown> | null;

/** Stands in for the extension's bridge: answers each page request by type, or stays silent. */
function fakeExtension(answer: Answer) {
  const seen: string[] = [];
  const onMessage = (event: MessageEvent) => {
    if (typeof event.data !== "object" || event.data === null) return;
    const data = record(event.data);
    if (data.source !== PAGE_MESSAGE_SOURCE) return;
    const type = String(data.type);
    seen.push(type);
    const reply = answer(type);
    if (!reply) return;
    window.postMessage(
      {
        source: EXTENSION_MESSAGE_SOURCE,
        type: CHECK_RESULT_TYPE,
        requestId: data.requestId,
        ...reply,
      },
      window.location.origin,
    );
  };
  window.addEventListener("message", onMessage);
  listening.push(() => window.removeEventListener("message", onMessage));
  return { seen };
}

const hello = (version: string) => ({
  ok: true,
  version,
  agencies: ["padi"],
  elearning: ["padi"],
  blocked: [],
});

// jsdom leaves `event.source` null for window.postMessage; the hook only trusts its own window.
beforeEach(() => {
  vi.spyOn(window, "postMessage").mockImplementation((message: unknown) => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: message,
        source: window,
        origin: window.location.origin,
      }),
    );
  });
});
afterEach(() => {
  for (const stop of listening.splice(0)) stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const query: AgencyCheckQuery = {
  agency: "padi",
  firstName: "Lena",
  cardNumber: "12345",
  lastName: "Reef",
  birthDate: null,
};

describe("requestAgencyPage", () => {
  it("says hello first, then hands the check over", async () => {
    const extension = fakeExtension((type) =>
      type === HELLO_REQUEST_TYPE
        ? hello(MIN_EXTENSION_VERSION)
        : { ok: true, pageText: "Card found" },
    );
    await expect(requestAgencyPage(query)).resolves.toEqual({ ok: true, pageText: "Card found" });
    expect(extension.seen).toEqual([HELLO_REQUEST_TYPE, CHECK_REQUEST_TYPE]);
  });

  it("fails fast as reloaded when the extension was removed, without waiting out the check", async () => {
    vi.useFakeTimers();
    const extension = fakeExtension(() => null);
    const reply = requestAgencyPage(query);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(reply).resolves.toEqual({ ok: false, reason: "extension_reloaded" });
    expect(extension.seen).toEqual([HELLO_REQUEST_TYPE]);
  });

  it("fails fast as reloaded when the copy answering is older than the page needs", async () => {
    const extension = fakeExtension((type) =>
      type === HELLO_REQUEST_TYPE ? hello("0.1.0") : { ok: true, pageText: "never read" },
    );
    await expect(requestAgencyPage(query)).resolves.toEqual({
      ok: false,
      reason: "extension_reloaded",
    });
    expect(extension.seen).toEqual([HELLO_REQUEST_TYPE]);
  });
});

describe("requestElearningPage", () => {
  it("is refused the same way when hello goes unanswered", async () => {
    vi.useFakeTimers();
    fakeExtension(() => null);
    const reply = requestElearningPage({
      agency: "padi",
      firstName: "Ana",
      lastName: "Ruiz",
      email: "ana@example.com",
      courseTitle: "Open Water Diver",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(reply).resolves.toEqual({ ok: false, reason: "extension_reloaded" });
  });
});
