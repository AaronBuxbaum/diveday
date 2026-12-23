# floating-promises

`scripts/check-floating-promises.mjs` asks the TypeScript checker about every statement in the programs of `tsconfig.json` and `src/worker/tsconfig.json`, and refuses a database query or promise that nothing awaits, returns, holds or marks `void`.

A Drizzle query runs only when awaited, so `db.update(trips).set(values)` on its own line compiles and changes nothing. A query (a value whose `then` comes from `drizzle-orm`) is refused in every file, test files included, and `void` does not excuse it, because `void` does not run it either. Await it or return it.

Any other promise is refused outside `*.test.*` files. Await it, or write `void` in front to say it is meant to run on its own. `void` does not handle a rejection, so keep the `.catch` where a failure matters, and in a service worker hand the promise to `event.waitUntil`. Test files are exempt from this half because React types `act(() => value)` as a promise when nothing is pending.

It also looks at a list of promises left on its own line or awaited (`await ids.map(save)` waits for nothing) and at a `forEach` callback that returns one. It does not follow a promise into a variable that is never read, or into another callback whose result its caller drops.

Biome 2.6.10's `noFloatingPromises` was tried first and reported none of the Drizzle statements planted for it, because it cannot infer their types; `noMisusedPromises` reported only the `forEach`. The checker comes from `typescript/unstable/sync`, which a TypeScript major may move; the guard's tests go red if it does. There is no list of allowed lines.
