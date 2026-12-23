# id-params

`scripts/check-id-params.mjs` reads every module under `src`, tests, fixtures and seed included, and refuses an exported function that takes three or more plain-string ids in a row, or six or more arguments of any type.

Two ids of one type can change places and the call still compiles: `getSeat(db, shopId, bookingId, tripId)` reads nothing, or the wrong diver. An object names each one at the call. Branded id types would refuse the swap too, and were turned down because every read and form would need a cast.

The fix is to keep `db` first and take the rest as one named object, destructured in the signature so a default stays a default: `getSeat(db, { shopId, tripId, bookingId, now = nowDate() }: { shopId: string; tripId: string; bookingId: string; now?: Date })`. A call typed as `any` or `unknown[]` does not follow the change, so check `src/test/cross-shop/hand-filled.ts` and any mock's recorded arguments.

An id is a parameter called `id` or ending in `Id` whose type is `string`, with or without `null` and `undefined`. Other text in a row (a locale, then a currency) is allowed, and so are two ids, a function the module does not export, and a function type. A Biome plugin was not used because it cannot follow `export { read }` back to its function. There is no list of allowed functions.
