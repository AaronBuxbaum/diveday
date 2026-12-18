# effects

`scripts/check-effects.mjs` counts calls to `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `requestIdleCallback` in each non-test file under `src/app` and `src/features`, and refuses a file above its number in the `effects` section of `scripts/ratchets.json`, or a file with none banked that gains one. A fall is not refused: bank it with `node scripts/check-effects.mjs --write`, so the list shrinks until it is empty.

An effect or a timer in a page is how a clash between two pieces of state gets patched in place of fixed, and agents copy the ones they find. Shared hooks under `src/components` and `src/lib` are not held: behavior that truly needs an effect or a timer lives there, named for what it does, and the page calls it.

The fix for red is to derive the value during render, do the work in the event handler that causes it, or read an outside store with `useSyncExternalStore`.
