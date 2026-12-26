import type { AppDb } from "@/db/client";
import type { Caller, ShopA } from "./fixture";

type TakesDb = (db: never, ...args: never[]) => unknown;
type ArgumentsOf<F extends TakesDb> =
  Parameters<F> extends [unknown?, ...infer Rest] ? Rest : never;

export type SceneCall = {
  fn: unknown;
  args: readonly unknown[];
  refusal?: string;
  namedLock?: true;
  run?: (db: AppDb) => unknown;
  signed?: string;
};

export function call<F extends TakesDb>(fn: F, ...args: ArgumentsOf<F>): SceneCall {
  return { fn, args };
}

export function refused<F extends TakesDb>(
  refusal: string,
  fn: F,
  ...args: ArgumentsOf<F>
): SceneCall {
  return { fn, args, refusal };
}

export function takesNamedLock<F extends TakesDb>(fn: F, ...args: ArgumentsOf<F>): SceneCall {
  return { fn, args, namedLock: true };
}

export function signedForCaller(signed: string, asked: SceneCall): SceneCall {
  if (asked.run) throw new Error("a call that runs itself cannot be handed the other shop's token");
  return { ...asked, signed };
}

export function read<Args extends unknown[], Answer>(
  fn: (db: AppDb, ...args: Args) => Answer | Promise<Answer>,
  args: Args,
  seen: (answer: Answer) => unknown,
): SceneCall {
  return { fn, args, run: async (db) => seen(await fn(db, ...args)) };
}

export type OpenScene = (caller: Caller) => SceneCall[];
export type Scene = (db: AppDb, a: ShopA, b: Caller) => Promise<OpenScene>;

export function scene<Arranged>(
  arrange: (db: AppDb, a: ShopA, b: Caller) => Promise<Arranged>,
  calls: (caller: Caller, arranged: Arranged, a: ShopA) => SceneCall[],
): Scene {
  return async (db, a, b) => {
    const arranged = await arrange(db, a, b);
    return (caller) => calls(caller, arranged, a);
  };
}
