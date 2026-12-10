import { unstable_rethrow } from "next/navigation";

export type ActionCall<T> = { ok: true; value: T } | { ok: false };

export async function callAction<T>(run: () => Promise<T>): Promise<ActionCall<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false };
  }
}
