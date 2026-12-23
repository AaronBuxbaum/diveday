# platform-health

Is the platform itself all right? One row per signal on `/platform`: green or red, and a date. `/api/cron/platform-health` reads the outside services every Monday before the founder digest; `cronRoute` records each scheduled pass's last good run as it happens.

`rules.ts` turns readings into rows and says who may look. `collect.ts` reads GitHub, Sentry and AWS, all read-only. `store.ts` keeps the last reading. A reading nobody could take is red and says why: it never shows as green.

ADR [20261223-platform-health-page](../../../../docs/architecture/decisions/20261223-platform-health-page.md). Module shape: [20260730-feature-module-contracts](../../../../docs/architecture/decisions/20260730-feature-module-contracts.md).
