import path from "node:path";
import { vi } from "vitest";
import type { AppDb } from "@/db/client";
import { mustExist } from "@/lib/platform/must-exist";
import { appDb } from "@/test/app-db";
import { record } from "@/test/narrow";
import type { DbFunction } from "./discover";
import { FILLABLE_NAMES, type TwoShops } from "./fixture";
import { stringsIn } from "./oracle";
import { argumentsFor, classify, functionKey, type HandFill, type Perspective } from "./plan";
import type { Scene } from "./scene";
import { type CallOutcome, leaked, sweepCall } from "./sweep";

type Callable = (db: AppDb, ...args: unknown[]) => unknown;

export type AreaReport = {
  leaks: string[];
  uncalled: string[];
  unproven: string[];
  untagged: string[];
  staleTags: string[];
  notInArea: string[];
  calledTwice: string[];
  noIdsOfA: string[];
  withheld: string[];
};

class SceneOver extends Error {}

const holdsIdOfA = (value: unknown, fixture: TwoShops) =>
  [...stringsIn([value])].some((text) => fixture.fingerprint.ids.has(text));

const takesIdOfA = (fn: DbFunction, fixture: TwoShops) =>
  fn.params
    .slice(1)
    .flatMap((param) => param.fields ?? [param])
    .some(({ name }) => holdsIdOfA(fixture.asB.values[name], fixture));

function withText(node: unknown, from: string, to: string): unknown {
  if (node === from) return to;
  if (Array.isArray(node)) return node.map((entry) => withText(entry, from, to));
  if (typeof node !== "object" || node === null) return node;
  if (Object.getPrototypeOf(node) !== Object.prototype) return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, entry]) => [key, withText(entry, from, to)]),
  );
}

function handedTokenOfA(shopB: Asked, shopA: Asked): Asked[] {
  const { signed } = shopB;
  const token = shopA.signed;
  if (signed === undefined || token === undefined) return [];
  return [{ ...shopB, args: shopB.args.map((arg) => withText(arg, signed, token)) }];
}

function hidesFromB(asked: readonly Asked[], shopA: Asked, { callerA }: TwoShops) {
  const given = stringsIn([asked.map(({ args }) => args), callerA]);
  return [...stringsIn(shopA.args)].some((text) => !given.has(text));
}

export const areaOf = (fn: Pick<DbFunction, "file">) => fn.file.split("/")[0] ?? "";

async function exported(root: string, fn: DbFunction): Promise<unknown> {
  return record(await import(path.join(root, "src/db", fn.file)))[fn.name];
}

function describeLeak(outcome: CallOutcome): string {
  const found = outcome.evidence.map((evidence) => `${evidence.path} = ${evidence.value}`);
  const changed = outcome.changed.map((table) => `changed shop A's ${table}`);
  const linked = outcome.linked.map((link) => `left shop B a row pointing at shop A (${link})`);
  const locked = outcome.lockedRows ? ["locked shop A's rows"] : [];
  return `${outcome.key}: ${[...found, ...changed, ...linked, ...locked].join("; ")}`;
}

function callableOf(value: unknown, key: string): Callable {
  if (typeof value !== "function") throw new Error(`${key} is not exported at run time`);
  return (db, ...args) => Reflect.apply(value, undefined, [db, ...args]);
}

type Asked = {
  args: readonly unknown[];
  refusal?: string;
  namedLock?: true;
  run?: (db: AppDb) => unknown;
  signed?: string;
};

async function judge(
  db: AppDb,
  fixture: TwoShops,
  fn: DbFunction,
  call: Callable,
  shopB: Asked,
  shopA: Asked,
): Promise<{ leak?: string; unproven?: string }> {
  const ask = (asked: Asked, perspective: Perspective, watchLocks: boolean) =>
    sweepCall(db, {
      fixture,
      fn,
      call: asked.run ?? call,
      perspective,
      args: asked.args,
      watchLocks,
    });
  const { refusal } = shopB;
  const asB = await ask(shopB, fixture.asB, true);
  const asA = await ask(shopA, fixture.asA, false);
  const leak = leaked(asB) ? describeLeak(asB) : undefined;
  if (refusal !== undefined) {
    if (asA.error?.includes(refusal) && !asB.error?.includes(refusal)) return { leak };
    return { leak, unproven: `${asA.key}: not refused with "${refusal}" as shop A alone` };
  }
  if (asA.answer === "threw") return { leak, unproven: `${asA.key}: threw ${asA.error}` };
  if (leaked(asA) || asA.shape !== asB.shape) return { leak };
  const held = await ask(shopA, fixture.asA, true);
  if (held.lockedRows && !asB.lockedRows) return { leak };
  if (shopA.namedLock && held.namedLocks !== asB.namedLocks) return { leak };
  return { leak, unproven: `${asA.key}: ${asA.answer}, the same as shop B gets` };
}

export async function sweepArea(
  db: AppDb,
  {
    root,
    functions,
    fixture,
    scenes,
    handFills,
  }: {
    root: string;
    functions: readonly DbFunction[];
    fixture: TwoShops;
    scenes: readonly Scene[];
    handFills: ReadonlyMap<unknown, HandFill>;
  },
): Promise<AreaReport> {
  const known = new Map<unknown, DbFunction>();
  for (const fn of functions) known.set(await exported(root, fn), fn);
  const report: AreaReport = {
    leaks: [],
    uncalled: [],
    unproven: [],
    untagged: [],
    staleTags: [],
    notInArea: [],
    calledTwice: [],
    noIdsOfA: [],
    withheld: [],
  };
  const keep = (found: { leak?: string; unproven?: string }) => {
    if (found.leak) report.leaks.push(found.leak);
    if (found.unproven) report.unproven.push(found.unproven);
  };

  const staged = new Set<DbFunction>();
  const aimed = new Set<DbFunction>();
  const aimless = new Set<DbFunction>();
  for (const scene of scenes) {
    try {
      await db.transaction(async (transaction) => {
        const tx = appDb(transaction);
        const open = await scene(tx, fixture.shopA, fixture.callerB);
        const here = await fixture.rebased(tx);
        const asA = open(here.callerA);
        for (const [at, callB] of open(here.callerB).entries()) {
          const fn = known.get(callB.fn);
          if (!fn) {
            report.notInArea.push(String(callB.fn).slice(0, 80));
            continue;
          }
          staged.add(fn);
          if (takesIdOfA(fn, fixture)) (holdsIdOfA(callB.args, here) ? aimed : aimless).add(fn);
          const callA = mustExist(asA[at], "the same call as shop A");
          const withTokenOfA = handedTokenOfA(callB, callA);
          if (hidesFromB([callB, ...withTokenOfA], callA, here))
            report.withheld.push(functionKey(fn));
          const callable = callableOf(callB.fn, functionKey(fn));
          keep(await judge(tx, here, fn, callable, callB, callA));
          for (const { args } of withTokenOfA) {
            const outcome = await sweepCall(tx, {
              fixture: here,
              fn,
              call: callable,
              perspective: here.asB,
              args,
              watchLocks: true,
            });
            if (leaked(outcome)) report.leaks.push(describeLeak(outcome));
          }
        }
        throw new SceneOver();
      });
    } catch (error) {
      if (!(error instanceof SceneOver)) throw error;
    } finally {
      vi.unstubAllEnvs();
    }
  }

  for (const fn of aimless) if (!aimed.has(fn)) report.noIdsOfA.push(functionKey(fn));

  for (const [value, fn] of known) {
    if (staged.has(fn)) {
      if (fn.tag) report.staleTags.push(functionKey(fn));
      if (handFills.has(value)) report.calledTwice.push(functionKey(fn));
      continue;
    }
    const byHand = handFills.get(value);
    const verdict = classify(fn, FILLABLE_NAMES, byHand);
    if (verdict.kind === "unclassified") report.untagged.push(functionKey(fn));
    if (verdict.kind === "staleTag") report.staleTags.push(functionKey(fn));
    if (verdict.kind === "notFillable") {
      report.uncalled.push(`${functionKey(fn)}: ${verdict.missing.join(", ")}`);
    }
    if (verdict.kind !== "swept") continue;
    const args = byHand ?? ((perspective) => argumentsFor(fn, perspective));
    const call = callableOf(value, functionKey(fn));
    keep(
      await judge(db, fixture, fn, call, { args: args(fixture.asB) }, { args: args(fixture.asA) }),
    );
  }
  return report;
}
