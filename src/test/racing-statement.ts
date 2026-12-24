import type { DbExecutor } from "@/db/client";

const STARTERS = new Set<PropertyKey>(["select", "selectDistinct", "insert", "update", "delete"]);

/**
 * `db`, with `arrive` run just before the `nth` statement whose SQL matches `statement`, on the
 * executor about to run it: where a racing writer lands between two statements of one transaction.
 */
export function withRacingStatement<T extends DbExecutor>(
  db: T,
  statement: RegExp,
  arrive: (executor: DbExecutor) => Promise<unknown>,
  nth = 1,
): T {
  let seen = 0;
  const isDue = (query: unknown) => {
    if (!hasSql(query) || !statement.test(query.toSQL().sql)) return false;
    seen += 1;
    return seen === nth;
  };
  const wrapQuery = (query: object, executor: DbExecutor): object => {
    const wrapped: object = new Proxy(query, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function" || property === "constructor") return value;
        return (...args: unknown[]) => {
          if (property === "then" && isDue(target)) {
            return Reflect.apply(
              Promise.prototype.then,
              arrive(executor).then(() => target),
              args,
            );
          }
          const next: unknown = Reflect.apply(value, target, args);
          if (next === target) return wrapped;
          const chains = typeof next === "object" && next !== null && !(next instanceof Promise);
          return chains && ("from" in next || hasSql(next)) ? wrapQuery(next, executor) : next;
        };
      },
    });
    return wrapped;
  };
  const wrap = <E extends DbExecutor>(executor: E): E =>
    new Proxy(executor, {
      get(target, property) {
        if (property === "transaction") {
          return <R>(run: (tx: DbExecutor) => Promise<R>) =>
            target.transaction((tx) => run(wrap(tx)));
        }
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (!STARTERS.has(property)) return value.bind(target);
        return (...args: unknown[]) => wrapQuery(Reflect.apply(value, target, args), target);
      },
    });
  return wrap(db);
}

function hasSql(value: unknown): value is { toSQL: () => { sql: string } } {
  return typeof value === "object" && value !== null && "toSQL" in value;
}
