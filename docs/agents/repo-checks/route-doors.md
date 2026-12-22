# route-doors

`scripts/check-route-doors.mjs` reads every `route.ts` and `route.tsx` under `src/app` and refuses an exported handler (`GET`, `POST` and the rest) that no named door made. A door is a wrapper that checks who is asking before the handler's body runs, so a new route cannot forget to. The handler has to be exactly `export const GET = door(...)`, with the door imported from its own module: a wrapper around a door, a re-export and a local function of the same name are all refused.

| Door | Who it lets in |
| --- | --- |
| `staffApiRoute` | live staff of the session's shop, answered with a status |
| `staffShopRoute` | live staff on their own shop's `/shop/[shopSlug]` download |
| `staffCallbackRoute` | live staff coming back from an OAuth provider |
| `tokenRoute` | whoever holds a link, once its rate limits are spent |
| `webhookRoute`, `snsWebhookRoute` | a provider whose signature verifies |
| `beaconRoute` | any browser, rate limited, and every answer is the same |
| `appleWalletRoute` | Apple Wallet, with the pass's own token |
| `cronRoute` | the cron dispatcher, by its secret |
| `defineTestRoute` | the e2e harness |

What each door checks, in order, is in `src/features/platform/README.md`.

The routes with no door are banked in the `route-doors` section of `scripts/ratchets.json`, and that list may only shrink: a route that gains a door is banked in the same change with `node scripts/check-route-doors.mjs --write`. `/api/health`, `robots.txt`, `llms.txt` and `availability.json` stay on it on purpose. They are open to everyone and share nothing a door could check, and the health route must never touch the database (ADR 20260919-health-check-does-not-wake-the-database).

A route that has to be open to everyone is added with `--absorb "<why>"`, so the reason is in the diff.
