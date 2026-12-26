# shop-tick

Every shop cadence, every three hours: the scans `/api/cron/shop-tick` runs (issue #2715). Each is a
promise a fixed UTC hour cannot keep across zones, decided per shop in the shop's own day: the
minimum-head-count decision, pre-trip reminders, held sends, gear service reminders, recaps, crew
notices, the stale roll-call alert, the missing-diver alert's retry, the desk's trailing ping, the seat-sold email, a gifted package's email, a diver's credit for a buddy who dived, the
Monday email and the bookkeeper's month end.
The demo shops' boats at sea come home first, so no alert reads a demo boat as overdue. The minimum-head-count decision runs next, so no reminder goes out for a departure the same tick cancels. The other scans then run side by side. The Monday email and the month end run after all of them, so a long mail run spends only what is left of the function's five minutes; their claim rows leave the rest to the next tick.

A `?scan=<name>` rerun runs only those scans and never checks in to the shop tick's monitor. An unknown name is a 400 before anything runs.

Module shape: [20260730-feature-module-contracts](../../../../docs/architecture/decisions/20260730-feature-module-contracts.md).

## Owns

- The list of scans (`SHOP_TICK_SCANS`) and their order.
- Isolation: a scan that throws is reported under its own `cron_scan` tag, logged as
  `cron_shop_tick.scan_failed` with its name and sanitized error class/code, and answered as `null`.
  Error messages and query parameters never enter that log line.
- Whether the tick did its work (`shopTickIsHealthy`): every scan answered and no
  missing-diver report is still untold, however old: it stays unhealthy until an owner is told or
  the diver is found.
- The minimum-seats sweep's refund and mail loop (`sweepMinimumSeats`).

## Does not own

- The scans' reads and sends, which stay in `src/db/`: `src/features/messages/reminders.ts`, `src/features/after-the-dive/recap/store.ts`,
  `src/db/crew-and-boats/crew-notices.ts`, `src/features/boarding/roll-call-alerts/store.ts`, `src/db/boarding/missing-diver-alerts.ts`,
  `src/features/messages/desk-pings.ts`, `src/features/bookings/seat-sold-alerts.ts`, `src/features/day/how-it-went/email.ts`, `src/db/messages/held-sends.ts`,
  `src/features/gear/work-order-follow-up/store.ts`, `src/features/reports/weekly-digest/digest.ts`, `src/features/money/bookkeeper/month-end-pass.ts`, `src/db/boarding/boarding-observations.ts`, `src/db/money/package-gifts.ts`, `src/features/money/trip-credit/buddy-credit.ts`, `src/db/trips/trips-minimum.ts` and `src/db/seed/boat-at-sea.ts`.
- The cron frame (the bearer gate, the Sentry monitor, the 503), which is `cronRoute`
  (`src/features/platform/cron-route.ts`), and the schedule, `config/crons.json`.
- Platform cadences that are not about a shop's day: retention, backups, integrations.

## Public surface

`./index.ts`: `runShopTick`, `shopTickIsHealthy`, `SHOP_TICK_SCANS`, `isShopTickScan`,
`sweepMinimumSeats` and their types. Deep imports are a `pnpm check:repo architecture` failure.

## May import

`@/lib/**`, `@/db/**`, and other feature modules' `index.ts`. Never `@/app/**`.
