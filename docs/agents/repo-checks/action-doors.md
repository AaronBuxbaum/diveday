# action-doors

`scripts/check-action-doors.mjs` reads every `"use server"` file under `src` (tests excluded) and refuses an export that no declaring function made. Each one is a public endpoint, so the declaring function checks who is asking, spends the rate limit and parses the input before the action's body runs. The export has to be exactly `export const x = defineAction(...)` with the function imported from its own module; types may be exported too.

| Declaring function | Who it lets in |
| --- | --- |
| `defineAction`, `defineAnswer` | live staff of the session's shop, past the action's gates |
| `defineTokenAction`, `defineTokenAnswer` | whoever holds a link, or a visitor to a shop's public pages, through the door the action names |
| `definePublicAction`, `definePublicAnswer` | anyone, once the limits the action names are spent |

What each checks, in order, is in `src/features/platform/README.md`.

The Biome rule `serverExport` refuses the same shapes in the editor, by name only. This guard also reads the import, so a local function called `defineAction` is refused.

Undeclared actions are banked in the `action-doors` section of `scripts/ratchets.json`, which may only shrink and holds none.
