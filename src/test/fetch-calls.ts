import type { Mock } from "vitest";

export function firstFetchCall(fetchImpl: Mock<typeof fetch>): {
  url: URL | RequestInfo;
  init: RequestInit;
} {
  const call = fetchImpl.mock.calls[0];
  if (!call) throw new Error("fetch was never called");
  const [url, init] = call;
  if (!init) throw new Error("fetch was called without a RequestInit");
  return { url, init };
}
