# route-doors

`scripts/check-route-doors.mjs` reads every `route.ts` and `route.tsx` under `src/app` and refuses an exported handler (`GET`, `POST` and the rest) that no named door made. A door is a wrapper that checks who is asking before the handler's body runs, so a new route cannot forget to. The handler has to be exactly `export const GET = door(...)`, with the door imported from its own module: a wrapper around a door, a re-export and a local function of the same name are all refused.

| Door | Who it lets in |
| --- | --- |
| `staffApiRoute` | live staff of the session's shop, answered with a status |
| `staffShopRoute` | live staff on their own shop's `/shop/[shopSlug]` download, or on `/shop` itself, which names no shop |
| `staffCallbackRoute` | live staff leaving for an OAuth provider or coming back from one |
| `diverRoute` | a diver signed in at the shop the URL names |
| `tokenRoute` | whoever holds a link, once its rate limits are spent |
| `webhookRoute`, `snsWebhookRoute` | a provider whose signature verifies |
| `webhookHandshakeRoute` | a provider proving it holds the verify token, echoed its challenge |
| `beaconRoute` | any browser, rate limited, and every answer is the same |
| `appleWalletRoute` | Apple Wallet, with the pass's own token |
| `cronRoute` | the cron dispatcher, by its secret |
| `publicRoute` | everyone, on purpose; `openBecause` says why |
| `defineTestRoute` | the e2e harness |

What each door checks, in order, is in `src/features/platform/README.md`.

A route that has to be open to everyone is `publicRoute({ openBecause, run })`. It checks nothing, so the guard holds it four ways: the handler is on `PUBLIC_HANDLERS` in `scripts/check-route-doors.mjs`, `openBecause` is a plain string with words in it, nothing under `/shop/**` or `/api/cron/**` may be public, and a listed handler that is no longer public comes off. The guard's test pins the length of the list, so adding one changes an expected answer, which `scripts/check-referee-edits.mjs` sends to a rules review. `/api/health` is one because a monitor should hold no credential, and it must never touch the database (ADR 20260919-health-check-does-not-wake-the-database).
