# raw-messages

`scripts/check-raw-messages.mjs` holds the contract between a message the server fetches unformatted and the client that fills it in. `t.raw(key)` hands a template across the server/client boundary, and `fill()` replaces a bare `{name}` and nothing else. So an ICU plural, select, date or number in such a message reaches the screen as source, and an ICU-escaped `'{depth18}'` keeps its quotes. `pnpm check:repo locale` passes either way, because both bundles carry the key.

It reads every `.ts` and `.tsx` under `src` outside `src/i18n/locales`, and the bundles of every locale composed as `src/i18n/messages.ts` and `staff-messages.ts` compose them. It refuses, naming each file and line:

- a `.raw("key")` (with any receiver, and across a formatter's line break) whose key resolves in no en-US bundle;
- a `.raw()` of a template whose static head (`` `a.b.pre${x}` ``) starts no en-US key; every key under that head is judged by the two rules below;
- a `.raw()` message that carries an ICU argument type in any locale;
- a `.raw()` of an en-US message holding an ICU-escaped brace (`'{`), in app code or a test;
- a call whose whole argument list is dotted keys (`t("a.b")`, `staffT(x ? "a.b" : "c.d")`) on an en-US message that names an argument, which throws `FORMATTING_ERROR` outside production and prints the template in it.

Tests are left out of the first, second and fourth rules, because a composition test searches a page's source for `t("…")` as a needle. That the patterns still match is held by planted examples in `scripts/check-raw-messages.test.mjs`, not by a count of the tree. A scan handed no file is refused.

The fix for a composed plural is a `…One`/`…Other` pair for `pluralForm()`; for an escaped message, `t()`; for an argument, pass it.
