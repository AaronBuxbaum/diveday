# client-values

`scripts/check-client-values.mjs` follows every page, layout and route under `src/app` through the modules the server renders, and refuses one that reads into a value imported from a `"use client"` module: an index, a property, an unpacking, its keys, a spread, a loop over it or a template, whether it was imported by name, by default or with the whole module.

On the server such an export is a reference to the client's module, not the value, so the read gives `undefined`. TypeScript and jsdom tests both see the real object, so nothing else notices until the page is rendered. In round 98 it would have broken the trip roster for any party with two seats owing.

The fix is to move the value to a module without `"use client"` and import it from both sides. Handing the value on as a prop is allowed, because React resolves the reference in the browser, and so is rendering a component. A capitalised mixed-case name is taken to be a component. The guard reads text, so it does not see a value that reaches a server module through a re-export, or one handed to a server helper that reads it under its own parameter name.
