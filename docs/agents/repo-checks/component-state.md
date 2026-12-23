# component-state

`scripts/check-component-state.mjs` parses each non-test file under `src`, counts the `useState` calls each component or hook makes itself, and refuses one that makes more than five. Files whose largest component was over five when the guard was written are banked in the `component-state` section of `scripts/ratchets.json`: their count may fall and never rise. Bank a fall with `node scripts/check-component-state.mjs --write`.

A screen whose state is many separate values can hold combinations that make no sense. The address search kept its list and its highlighted row apart, so a closed list still had a highlighted row and a screen reader was pointed at an option that was gone.

The fix for red, in this order:

1. **Delete the state.** A text field read only at submit is uncontrolled and read from `FormData`; a form whose action may refuse keeps what was typed with `onReset={(event) => event.preventDefault()}`, because React resets a form after its action. A value that follows from others is computed.
2. **Join what changes together** in one value whose type lists the situations it can be in, changed by named events in a pure reducer in its own file, tested without rendering. `import-file.ts` under `src/app/shop/[shopSlug]/settings/import/` is one. Five unrelated fields in one object are still five.
3. **Give a part its own state** when only that part reads it: a separate component or hook that owns it.
