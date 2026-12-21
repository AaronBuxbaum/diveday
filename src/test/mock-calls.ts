import type { Mock } from "vitest";

export function callArgs<A extends unknown[]>(mock: Mock<(...args: A) => unknown>, index = 0): A {
  const call = mock.mock.calls[index];
  if (!call)
    throw new Error(`the mock was called ${mock.mock.calls.length} time(s), not ${index + 1}`);
  return call;
}
