import { isDeepStrictEqual } from "node:util";

const LOOK_AGAIN_MS = 50;

/**
 * Something that must not change for a while: read it, keep reading it until the time is up, and
 * fail on the first reading that differs. Resolves to the value it held.
 */
export async function staysTheSame<T>(read: () => Promise<T>, forMs: number): Promise<T> {
  const first = await read();
  const until = performance.now() + forMs;
  while (performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    const now = await read();
    if (!isDeepStrictEqual(now, first)) throw new Error(`changed from ${first} to ${now}`);
  }
  return first;
}
