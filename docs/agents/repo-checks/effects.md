# effects

`scripts/check-effects.mjs` diffs the branch against its merge base with the trunk and counts calls to `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `requestIdleCallback` in each changed non-test file under `src/app` and `src/features`. A file's count may not rise, and neither may the total across the diff, so a split carries its calls along and nothing new is written. Nothing is banked.

An effect or a timer in a page is how a clash between two pieces of state gets patched in place of fixed, and agents copy the ones they find. Shared hooks under `src/components` and `src/lib` are not held: behavior that truly needs an effect or a timer lives there, named for what it does, and the page calls it.

The fix for red is to derive the value during render, do the work in the event handler that causes it, or read an outside store with `useSyncExternalStore`.
