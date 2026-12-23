# effects

`scripts/check-effects.mjs` refuses a call to `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` or `requestIdleCallback` in a non-test file under `src/app` or `src/features`, unless the call is tagged: `// allow-effects: <why>` trailing its line or in the comments directly above it. It also refuses a tag with no reason, and a tag whose call is gone. There is no banked count and no shared file to conflict on. The tag grammar is `scripts/exception-tags.mjs`.

An effect or a timer in a page is how a clash between two pieces of state gets patched in place of fixed, and agents copy the ones they find. Shared hooks under `src/components` and `src/lib` are not held: behavior that truly needs an effect or a timer lives there, named for what it does, and the page calls it.

The fix for red is to derive the value during render, do the work in the event handler that causes it, or read an outside store with `useSyncExternalStore`. A new tag is a last resort, and its reason says what none of those could do.
