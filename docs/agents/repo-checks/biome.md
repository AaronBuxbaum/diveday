# Now Biome rules

Nine guards that were one syntactic pattern each are rules in `pnpm lint` now: a GritQL plugin in `scripts/lint-rules/<rule>.grit`, scoped and exempted by an `overrides` entry in `biome.json`, and tested through that real config by `scripts/lint-rules/lint-rules.test.mjs`. A rule reads the syntax tree, so a comment or a string that only *mentions* the call is no longer refused; nothing else moved. That was checked before the guards were deleted: each old guard and its rule ran over every `.ts`/`.tsx` under `src/` with scopes and exemptions lifted, then over a copy with the refused shapes and their look-alikes injected into every `try` body, `catch` body and function in the tree (from 722 refused lines for `timezone` to 4,733 for `redirectInTry`), and the two sets of refused lines were identical apart from the twelve comment lines `clock` used to count. `pnpm lint:rules` runs these rules alone.

The escape hatch is Biome's own, and its reason is required: `// biome-ignore lint/plugin/<rule>: <why>` on the line above. One with nothing after the rule name is itself an error, so the hatch cannot be taken silently. A file-wide exemption is a negated glob in the rule's `biome.json` override, with its reason in this section.

**Three guards stay scripts, on evidence (issue #2359).** A GritQL rule sees one syntax node at a time and Biome's regex has no lookaround, so a port is only made when an injected corpus shows it refuses exactly the lines the script refuses. the tokens rule of `check-styles` fails that test both ways: its issue-citation exemption reads the text *before* a `#722` across node boundaries and per occurrence (`"issue #722 and #333"` refuses only `#333`), which a per-string pattern cannot, and the script scans all non-comment text, so a private field `this.#fed` is refused by the script and not by a string rule, while `"https://x//#fff"` is the reverse. the type-ramp rule of `check-styles` reads comment lines (its `diveday:allow-type-ramp:` marker on the line above, and a spelling inside a comment) and judges `LEAD_TITLE_CLASS` by the file's directory, none of which a GritQL pattern sees. `check-uuid-segments` judges a page by its directory path. Revisit when Biome's plugins can read trivia and paths.

## clock

Refuses `new Date()` and `Date.now()` in `src/lib`, `src/db` and `src/features`, tests included; read time through `nowDate()` / `nowMs()` in `src/lib/time/clock.ts`. The demo seed is clock-anchored and dozens of surfaces render relative time, so a live wall-clock read in domain or data code is what makes visual baselines drift: the clock module is the one seam the e2e fleet freezes (`DIVEDAY_CLOCK`), and in production it is the native call byte for byte. `src/app` is out of scope because client components read the browser clock, which the e2e specs freeze with `page.clock`. Tests are in scope because dozens of them once drifted into depending on real time running ahead of the frozen instant (`new Date(Date.now() + 1000)` as an upper bound, a session placed relative to real time and read back against `nowMs()`), and failed as a mass the day the instant moved. Exempt: `src/lib/time/clock.ts`, and `src/lib/time/clock.test.ts`, whose assertion is bracketing `nowMs()` between two real readings.

## intlCache

Refuses `new Intl.*` (except `Intl.Locale`, a parsed value with nothing to compile) and `.toLocaleString` / `.toLocaleDateString` / `.toLocaleTimeString`, optional-chained or not, outside tests in `src/app`, `src/components`, `src/lib`, `src/db`, `src/features` and `src/i18n`. Build formatters through `src/lib/time/intl-cache.ts`; a date goes through a `src/lib/time/format.ts` helper. Constructing a formatter is ~12x the cost of reusing one and this app formats on essentially every render; it regressed twice before it was checked (ADR 20260807-intl-formatter-cache). The `toLocale*` family is on the list because each call builds a formatter internally *and* picks its own fields: the forecast's "last updated" line told divers `10:33:06` (issue #799). `toLocaleLowerCase` / `toLocaleUpperCase` fold case and are allowed. Exempt: `src/lib/time/intl-cache.ts`, which is the cache.

## timezone

Refuses `new Intl.DateTimeFormat(…)` and the three `toLocale*String` calls whose arguments do not mention `timeZone`, outside tests in `src/app`, `src/components`, `src/lib`, `src/db` and `src/features`. Every timestamp is a UTC instant shown in the shop's zone, and these APIs fall back to the host zone — UTC on every server and in CI — so a 7:30 AM Key Largo departure renders 11:30 AM, plausibly and silently. The rule is "name a zone", not "name the shop's zone": `timeZone: "UTC"` for a date-only value (`src/lib/time/calendar-date.ts`) is a visible choice and passes. `timeZoneName` alone does not count. Within its scope it overlaps `intlCache`, which refuses the same calls everywhere except `src/lib/time/intl-cache.ts`; this is the rule that holds the cache itself to naming a zone.

## redirectInTry

Refuses a call that unwinds the render — `redirect`, `permanentRedirect`, `notFound`, `forbidden`, `unauthorized`, this repo's `revalidateAndRedirect`, `requireStaffSession` and `requireShopSurface`, and any function the same file declares `: never` or `: Promise<never>` — written inside a `try` body (callbacks nested in it included), or with `.catch(…)` chained straight onto it, anywhere in `src/` outside tests. These throw a sentinel the framework turns into a 307/404/403/401, so a `try` around one catches the refusal itself and the page below the gate renders for someone the gate said no to: a tenant-isolation bug, since `requireShopSurface`'s whole contract is that every refusal throws. `catch { redirect(…) }` is a refusal decided by the failure and is correct; so is a redirect after the `try`. Tests are exempt because asserting a helper throws means catching the sentinel. The guard this replaced was a 439-line lexical masker that had to fail loudly when it lost its footing; Biome parses the file, and one that does not parse fails lint. Not covered, stated rather than implied: a `return` inside `finally`, which lint already refuses.

## softDelete

Refuses a delete called anything else in the message bundles under `src/i18n/locales/` — the one door user-facing words come through, since `check:copy` already refuses hard-coded copy in a component. Four plugins, one diagnostic prefix: `softDeleteKey.grit` holds every **key name** in every locale to archive/unarchive/deactivate/retire/soft-delete (a key named `archiveSite` is what the next author reads before writing the string under it); `softDeleteEnUs.grit` and `softDeleteEsEs.grit` hold each locale's **values** to its own word list; `softDeleteLocale.grit` fails every bundle in a locale with neither, so a third language states its own list rather than passing by default. 49 strings were in that state until 2026-08-20, each trailed by a sentence explaining which history survived, and the vocabulary drifted back twice on its own because it is what the storage model is called in the code (`archiveCertification`, `waiver_templates.archived_at`; internal names stay out of scope, deliberately: nobody reads them). So the English list also refuses the reassurance — "off your active lists", "history is kept", "kept for records" (issue #779) — and "Retire", which the ADR bans by name. A bare "remove" is **not** refused: it is the right word about sixty times, for taking something out of a collection it belongs to, and no pattern can tell those from a delete wearing it. Spanish names only the unambiguous action forms (`archivar`, `archivando`, `desarchivar`, `retirar`, `retirado`, and the reassurance), because `archivo` is the ordinary word for a *file*. JSON has no comment for a `biome-ignore`, so an exception is a `not` clause in the locale's plugin naming the exact string, with its reason beside it; there are none. Before its script guard was deleted, it and these plugins ran over 5,190 entries built from every seventh real string in both locales with a banned or look-alike word spliced into each, and refused the same ones (ADR 20260820-every-delete-is-soft).

## sentryImports

Refuses a static import of `@sentry/nextjs` that brings in a value (a namespace, a default, or any named binding not marked `type`) under `src/app`, outside tests and `src/app/sentry-browser-sdk.ts`, the browser re-export a Client Component loads dynamically. A route reports through `sentry` from `src/features/platform/sentry-server.ts`, which imports the SDK on first use and only when a DSN is configured, so a cold start does not parse the SDK's server chunk before the route has checked anything. `import type` and a dynamic `import()` pass. Biome's own `noRestrictedImports` was tried first and refuses both, which is why this is a plugin.

## seatStatus

Refuses `ne(bookings.status, "cancelled")` under `src`, outside tests and `src/db/trips/trips-queries.ts`, which defines the two answers (issue #2758). The clause was typed by hand more than 200 times and reads as one thing while meaning two: the seats somebody still holds (`seatHeld`) or everyone not cancelled, a `no_show` included (`seatNotCancelled`). A reader names which.

## seatLock

Refuses a `.for("update")` or `.for("no key update")` that locks `bookings` rows (a query read `from(bookings)` with no `of`, or any `of` naming `bookings`) under `src`, outside tests and `src/db/bookings/seat-locks.ts`. That file is the one door: `lockSeat(tx, { shopId, bookingId })` and `lockDeparture(tx, query)` take the departure `for no key update` with a bounded wait (`boundLockWaits`) and hand back `seatRows(query, of)`, so the seat can only be locked after its departure; `lockSeatsInOrder` locks a party's seats by id; `lockSeatRows(query, { of })` locks seat rows under whatever the caller already holds. Writers taking the departure and the seat in opposite orders deadlock (`seat-lock-order.postgres.test.ts`); the order used to be restated in comments at every writer. Tests: `scripts/lint-rules/seatLock.test.mjs`.

## markOrder

Refuses a hand-written order on a roll-call mark under `src/db`, `src/features`, `src/app` and `src/lib` (tests, `src/db/schema/` and `src/db/boarding/roll-call-order.ts` excluded): `asc`/`desc` or a bare `orderBy` column on `occurredAt`, `createdAt` or `seq` of `seatMarks`, `crewMarks` or `rollCallEventsBothSubjects`; a `gt`/`lt`/`gte`/`lte` on a mark's `seq`, or between a mark's order column and another row's; a `${marks.seq}`, or an order column followed by `asc`/`desc`, in a `sql` template. ADR 20260815-roll-call-order-is-a-property-of-the-data exists because one copy that forgot `seq` left every test green and a diver reading as back aboard. The order lives in `roll-call-order.ts` (`newestMarkFirst`, `oldestMarkFirst`, `auditMarkFirst`, `isNewerMark`); in memory, `compareMarkOrder` in `src/lib/boarding/roll-call.ts`. A date window on `occurredAt` is a filter, not an order, and passes. The rule also closes the doors an order could slip through: an `alias()` of a mark view outside the door (an anti-join takes `markWithNewer(marks, name)`, which aliases the mark and its newer mark together), a copy of a mark view in a variable, a renamed import, and a read off a namespace. This replaced `check-roll-call-order.mjs`, a line regex that followed `const x = alias(...)` bindings by text. Tests: `scripts/lint-rules/markOrder.test.mjs`, which opens with that guard's case.

## eventScope

Refuses a `.from(<table>)` or a join of an append-only event table (every `…Events…` name but `stripeWebhookEvents`, which carries no shop, plus `executedDives`, `recapPhotos`, `tripRecapPhotos`, `seatMarks` and `crewMarks`) whose statement holds no `eq(<table>.shopId, …)` or `inArray(<table>.shopId, …)`, under `src/db`, `src/features`, `src/app` and `src/lib` (tests, `src/db/schema/`, `src/db/seed/` and `src/features/records/retention/store.ts`, the prune across every shop, excluded). A read by trip or parent id alone is right today, because the id belongs to one shop, but the tenant boundary then rests on the id rather than the column that states it, and the read misses the index, which leads with `shop_id`; a nightly cron once wrote that shape the day after a review fixed two of them. A projection, a join to `shops` or a `groupBy` names the column without filtering by it and does not count, and a filter in a neighbouring statement or inside a callback the read is not under does not cover it. A copy of the table in a variable and a renamed import are refused, so every read stays visible. A read across shops by design carries `// biome-ignore lint/plugin/eventScope: <why>` on the line above the `.from(`. This replaced `check-event-scope.mjs`, which looked for the filter in a 40-line window after the `.from(` and did not see joins; writing the rule found one join (the integration delivery drain) that joined the event by id alone, now joined on the shop too. Tests: `scripts/lint-rules/eventScope.test.mjs`, which opens with that guard's case.

## personInsert

Refuses an `.insert(peopleWithRemoved)` under `src` outside `src/db/people/people.ts`, tests, `*fixtures*` files, `src/db/seed/`, `src/test/` and `src/app/api/test/` (a fixture has no door). Every person is minted by `createPerson`, which writes `people.origin` and the roles with the row; the column defaults to `seed`, which says no door wrote the person, so a hand insert is a person with no honest origin and possibly no role. Nine places once minted people by hand. A copy of `peopleWithRemoved` in a variable or a renamed import is already refused by `removedRowsRead`, so the insert cannot be hidden behind another name. This replaced `check-person-door.mjs`, a regex over the same files whose escape marker no file used. Tests: `scripts/lint-rules/personInsert.test.mjs`, which opens with that guard's case.

## unknownCast

Refuses a cast through `unknown` (`x as unknown as T`, parenthesized, or in angle brackets) in production `src`: tests, `*.test-support.*`, `*-test-fixtures.*`, `src/test/` and `.d.ts` files excluded. The cast tells the compiler to stop checking, so a renamed column, a changed jsonb payload or a raw SQL result of a new shape still compiles and fails at runtime. Type the value at its source: `$type<>()` on a jsonb column, a zod parse for a payload from outside, `DbExecutor` for a reader that may run in a transaction. The two casts left carry a `biome-ignore` with their reason: the node-postgres database typed as the PGlite driver's `AppDb` (`src/db/client.ts`), and the staff translator next-intl types against the diver bundle (`src/i18n/use-staff-translations.ts`). This replaced `check-unknown-casts.mjs`, a per-file ratchet that let the count only fall; the rule holds it at zero. Tests: `scripts/lint-rules/unknownCast.test.mjs`.

## departureOffset

Refuses, under `src/app`, `src/components`, `src/db`, `src/features` and `src/lib` (tests, `src/db/seed/`, `src/db/demo/demo-refresh.ts` and the ladder's home `src/lib/trips/departure-clock.ts` excluded), three ways of asking "has this departure sailed or come back" by hand: a comparison (`<`, `>`, `<=`, `>=`) with an offset added to a `startsAt`/`endsAt` (`trip.startsAt.getTime() + …`) in one of its operands; a name bound, anywhere in the same function, to a value whose initializer adds such an offset and then compared with the clock (`now`, `nowDate()`, `nowMs()`, `Date.now()`); and any `*_BUFFER_MS` declared outside the ladder. Ask `hasSailed()`/`hasReturned()` (`src/lib/trips/trips.ts`) or a named rung of the ladder (`rungTime`, `recapIsDue`, …). Trips run late, and a check that forgets the hour of grace does not throw: it tells a diver on the dock at 07:05 that the 07:00 boat is in their history. The hour was once spelled fifteen times, in nine private constants and six inline literals, each correct on the day it was written. Construction is left alone (the seeds build dates from a departure all day), and so is a derived date compared with anything but the clock. An offset that asks a different question (a fly-safe wait, the rehearsal clearing's days) carries `// biome-ignore lint/plugin/departureOffset: <why>` above the comparison. This replaced `check-departure-buffer.mjs`, whose split-across-lines half looked eight lines past a binding whose own line held the offset; the rule looks through the function, and writing it found the trip-phase hold (`src/lib/trips/trip-phase.ts`) adding the buffer by hand inside a conditional binding, now `rungTime("back_grace_over", { endsAt })`. Tests: `scripts/lint-rules/departureOffset.test.mjs`, which opens with that guard's case.

## errorToast

Refuses the JSX attribute `role="alert"` (quoted, in braces or in a template) in a `.tsx` file under `src/app`, `src/components` or `src/features`, tests excluded. An error is a toast, never a component left on the page (Aaron, 2026-11-13): `ErrorToast` (`src/components/Toast.tsx`), reached through `FormStatus`, a `danger` `ShopNotice` or directly, leaves after a beat; a field's own validation hint stays beside its control through `Field`'s `error`. The `biome.json` override lists the files whose live region is not an error, each for its reason: `Toast.tsx` (the error toast itself), `ui/form.tsx` (`Field`'s own validation hint), `ui/InlineConfirm.tsx` (a confirmation the person answers), the offline manifest's `shared.tsx` (lost offline work the crew must acknowledge), `CheckpointNav.tsx` and `CheckpointGapGuard.tsx` (blocking roll-call prompts that take focus), `StageStrip.tsx` (the send-everyone-home confirmation), `OfflineManifestManager.tsx` (already a fixed, auto-leaving notice), `ConflictGuardedForm.tsx` (an edit conflict carrying its Reload action), `ScheduleBuilder.tsx` (a removal confirmation and a live move preview) and `TripPacket.tsx` (a printed paper notice). Adding a file there is a rule change the pull request names. This replaced `check-error-toasts.mjs`, a line regex over `src/app` and `src/components` whose allow-list also named three `src/features` files it never scanned and one file that no longer exists; the rule scans `src/features` too. Tests: `scripts/lint-rules/errorToast.test.mjs`, which opens with that guard's case.

## numberedList

Refuses browser numbering under `src/app` and `src/components`, tests excluded: in a `.tsx` file, a string, JSX string or template chunk holding `list-decimal`, `list-[decimal]` or `list-style: decimal`, and a `listStyle`/`listStyleType` style property whose value says `decimal`; in a `.css` file (`numberedListCss.grit`), a `list-style` or `list-style-type` declaration whose value says `decimal`. A column of 1 2 3 4 looks clickable and is rarely truly ordered (Aaron, 2026-11-17), so a list is bullets, plain sentences or a heading per item. A semantic `<ol>` that draws no numerals is fine, and a numeral that is the item's own data (a printed form's question number, a manifest row) is written in the markup. This replaced `check-numbered-lists.mjs`, a line regex over the same files. Tests: `scripts/lint-rules/numberedList.test.mjs`, which opens with that guard's case.

## subprocess imports in scripts

Not a plugin: Biome's own `style/noRestrictedImports`, in a `scripts/**` override (tests excluded), refuses `node:child_process` and `child_process` everywhere but `scripts/subprocess.mjs` and the two long-lived servers, `e2e-server.mjs` and `dev-server.mjs`, whose detached process group is the bound and whose signal handlers reap it. Every other subprocess goes through a wrapper that takes a `timeoutMs`: `runBounded`, `readBounded`, `runBoundedAsync`, or `captureBoundedAsync` for a pass that keeps the child's output (`check-repo.mjs` spawning the guards, `check-all.mjs` running the gate's phases). A child that wedges produces no output, no exit and no diagnosis, which is how `pnpm check` once hung for good on a cloud runner. This replaced a source-text test in `scripts/subprocess.test.mjs` that read only the top-level `.mjs` files and exempted the two checkers. Tests: `scripts/lint-rules/subprocessImports.test.mjs`.

## personDelete

Refuses `.delete(peopleWithRemoved)` (or of `includingRemoved(peopleWithRemoved)`) anywhere under `src`, tests excluded. Retention prunes trails, never people, and erasure anonymizes the row in place (`src/features/records/anonymization.ts`), so every booking, waiver and roll-call mark that names a person still resolves. The one exemption carries a `biome-ignore` with its reason: `discardUnusedBuyer` in `src/db/money/orders/packages.ts` takes back the emailless buyer record a refused public order created a moment ago, before anything names it. Tests: `scripts/lint-rules/personDelete.test.mjs`.

## shopCurrencyWrite

Refuses `.update(shops).set(…)` whose values name `currency`, anywhere under `src` but tests, test support and `src/features/shop-setup/shop-currency.ts`. `setShopCurrency` there is the one door: it locks the shop row and answers `money-exists` once the shop holds a payment, order, checkout, credit or collection, because every stored amount is in the currency it was taken in. The database holds the same line on its own: each money table keys `(shop_id, currency)` to the shop's `(id, currency)`, so a switch under money fails whoever writes it, and a money row written beside a racing switch fails instead of landing in the old currency. The rule keeps writers on the door that answers `money-exists` rather than meeting that key. Creating a shop (`insert(shops)`) names its first currency and is not a switch. A currency written through a variable patch is not seen; none is. Tests: `scripts/lint-rules/shopCurrencyWrite.test.mjs`.

## cookieScope

Refuses, anywhere under `src` outside tests, a `domain` property (any case, quoted or shorthand) in the arguments of a cookie `.set(…)` (a receiver whose text names a cookie or a jar: `res.cookies`, `cookieStore`, `(await cookies())`, `jar`), and better-auth's `crossSubDomainCookies`, `cookieDomain` or `defaultCookieAttributes` as an object key. A cookie without `Domain` is host-only; `media.dive.day` shares the app's registrable domain (`infra/lib/infra-stack.ts`), so a Domain-scoped session cookie would ride on every image request to a CloudFront edge we do not control, and only a `__Host-` prefix forbids a `Domain` (the session cookie is `__Secure-`). A Domain passed through a helper's returned attributes is not seen; none does. This replaced `cookie-scope.test.ts`, a text scan of `cookies.set(` arguments plus a substring check of `src/db/accounts/auth.ts`; the rule also reads `cookieStore.set`, `jar.set` and an awaited `cookies()`, which the scan's `cookies.set(` pattern missed, and the knobs in every file. Tests: `scripts/lint-rules/cookieScope.test.mjs`.

## buddyTeamWrite

Refuses an `insert`, `update` or `delete` of `buddyTeamMembers` or `buddyTeamEvents` under `src` outside `src/db/boarding/buddy-teams.ts`, the seeds and tests. Every buddy-team act appends a `buddy_team_events` row (ADR 20260804-buddy-teams), and the store is the one file whose every member write records its event in the same transaction, so a team changed anywhere else leaves no trail of who paired whom. The one exemption carries a `biome-ignore` with its reason: erasure (`src/features/records/anonymize/activity.ts`) redacts an erased person's name inside past events, element for element. Retention prunes the events through its generic table list in `src/features/records/retention/store.ts`, which this rule does not read. Tests: `scripts/lint-rules/buddyTeamWrite.test.mjs`.

## waiverWrite

Refuses an `insert`, `update` or `delete` of `waiverRecords` (or `schema.waiverRecords`) under `src` outside `src/db/waivers/waiver-records.ts`, the seeds, tests and one fixture, `src/test/shop-facts/mark-mixed-waiver-delivery.ts`, which moves a record's `createdAt` and has no act to call. It also refuses importing the table under another name, aliasing it to a constant, and handing it to anything but a read (`from`, a join, a `select`, a `for` lock, `getTableColumns`, `getTableName`, the schema's `sameShopKey`): a helper's argument, bare or inside an object, is where a write could no longer be seen. A table kept in a constant object (the export registry) is not followed; a fixture that takes a release back calls `supersedeLiveWaivers` (`src/test/shop-facts/take-back-releases.ts`). The table module names each write for its act: `issueWaiverRecord`, `recordSignedWaiver` (a desk signature or an import), `markWaiverStarted`, `signPendingWaiver`, `sealWaiverRecord`, `recordWaiverSealVerdict`, `supersedeLiveWaivers`, `retireDeclinedMedicalReview`, `answerMedicalReferral`, the diver's doctor's form (`recordDiverMedicalForm`, `releaseDiverMedicalFormFrom`, `withdrawDiverMedicalForm`), delivery (`recordWaiverDeliveryAttempt`, `recordWaiverProviderStatus`), moves (`moveUnsignedWaiverLinks`, `refileWaiverRecord`) and erasure (`eraseWaiverRecordsOf`, `eraseWaiverGuardianEmail`, `forgetWaiverMessageIds`). Boarding readiness reads this record, and sixteen files used to write it: one door is where "one live record per seat" and "complete never beside an open referral" are kept. Tests: `scripts/lint-rules/waiverWrite.test.mjs`.

## orderStatusWrite

Refuses, under `src` outside the seeds, tests and `src/test`, an `update` of `orders` (or `schema.orders`) that writes `status` (a `status:` key or shorthand) or whose `.set(…)` is not an object literal or spreads one, unless a function around it calls `orderTransitionAllowed(from, to, door)` from `src/lib/money/order-transition.ts`. It also refuses importing the table under another name or aliasing it to a constant. There is no list of exempt writers: the writers are whichever functions ask the table, today `applyOrderUpdate` (`src/db/money/orders/settle.ts`), the counter doors (`src/db/money/orders/counter.ts`), `src/features/money/local-orders.ts`, the recorded-purchase refund (`src/features/money/recorded-purchases/store.ts`) and the failed-refund reversal (`src/features/money/refund-failures.ts`). An insert opens an order and is left alone. Reports, refunds and the seat's payment row read the status, and an order written past the table could go from paid back to open. Tests: `scripts/lint-rules/orderStatusWrite.test.mjs`.

## openGraph

Refuses an `openGraph: { … }` block under `src/app` that spreads neither `openGraphSite` (`src/lib/public-site/site-metadata.ts`) nor `sharedLinkCard` (`src/lib/public-site/marketing.ts`, which contains it plus the card image). Next merges `metadata` shallowly, so a page-level block *replaces* the root layout's and takes `og:site_name`/`og:type` with it; six pages were in that state before 2026-08-12. The failure only renders in someone else's chat window, and the e2e route lists that assert the tags are hand-maintained, so the rule is what covers a page added tomorrow. A route that must not name the site takes the `biome-ignore` hatch with its reason.

## redirectSlugs

Refuses a `Location` property whose value interpolates a bare `${shopSlug}` in a template literal, in `src/app/shop/**/route.ts` (issue 1569). Next hands a route handler the slug already decoded, so a `?` or `#` in it turns the rest of a hand-built URL into its query or fragment, and `../` walks off the `/shop/` prefix. Build it with `shopPath` from `src/lib/platform/staff-notices.ts`, which escapes each segment.

## testRoute

Refuses, in `src/app/api/test/**/route.ts`, an exported `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`/`OPTIONS` that is not `defineTestRoute(...)` (`src/features/platform/e2e-test-routes/rules.ts`). The door refuses without the harness bearer before the handler reads a body or resolves a shop; a hand-written handler could check it late or not at all, and the door's `accountToken` fact makes a missed check account takeover. This replaced checks 2 and 3 of `check-e2e-fixtures.mjs` (a text scan that each handler called `e2eTestRouteAuthorized`, and that each was a row in `seed-routes.test.ts`'s hand-kept table); that test now walks the route files itself. Tests: `scripts/lint-rules/testRoute.test.mjs`.

## serverExport

Refuses, in a `"use server"` file anywhere under `src` (tests excluded), any export that is not `export const x = defineAction(…)`, `defineAnswer(…)`, `defineTokenAction(…)` or `defineTokenAnswer(…)`, or a type. A hand-written action opens its own session and parses its own form, so refusals drift between near-identical buttons, and a `shopSlug` it takes from the browser can name another shop. A staff declaration (`src/features/platform/server-action.ts`) reads the shop from the session and builds paths with `ctx.path()`; a link's or public page's declaration (`src/features/platform/token-action.ts`) opens a door over its bound value. A factory builds the spec and the export calls the declaration on it (`defineAction(reservationVerb(…))`). The files that run before anyone is signed in, where no declaration fits, are listed by path in the rule itself (`before_sign_in`): `sign-in`, `email-sign-in`, `forgot-password`, `get-set-up`, `onboard` and `groups` actions, and `src/app/actions/set-locale.ts`, `passkeys.ts` and `demo.ts`. In those files an exported function still may not take a parameter named `shopSlug`, destructured or not. This replaced `check-declared-actions.mjs` (a regex over `src/app/shop`, `(token)` and `s` only) and the `slugAction` rule. Tests: `scripts/lint-rules/serverExport.test.mjs`.

## fakeLink

`scripts/lint-rules/fakeLink.grit` refuses `href="#"` and `href="javascript:…"` on any JSX element, `Link` included: a link that goes nowhere scrolls the page to the top. Something that acts is a button. Tests: `fakeLink.test.mjs`.

## formEncType

`scripts/lint-rules/formEncType.grit` refuses an `encType` or `formEncType` JSX attribute in any `.tsx` under `src`, tests excluded. Every form here posts through a function action, which sends multipart itself, and React warns when a form or a button names an encoding beside one. This replaced `form-enctype.test.ts`, a regex over `<form` tags whose `[^>]*` stopped at the first `>`, so an `encType` after an arrow-function action passed it. Tests: `formEncType.test.mjs`.

## actionInTry

Refuses, in a `"use client"` file under `src/app` or `src/components` (tests excluded), an `await` of a server action imported from an `actions` module (`./actions`, `../card-actions`, `@/app/actions/…`) inside a `try` whose `catch` does not call `unstable_rethrow` (issue #5222). An action that finds the session expired calls `redirect()` to sign-in, Next rejects the client's promise with that sentinel, and a bare `catch` painted "couldn't reach" or an empty answer instead of letting it through. Call the action through `callAction` (`src/components/call-action.ts`), which answers `{ ok: true, value }` or `{ ok: false }` and rethrows Next's sentinels; a `try` that also wraps browser calls (the passkey ceremony) calls `unstable_rethrow(error)` first in its `catch`. An action passed in as a prop is invisible to the rule (it reads one file), so the assist buttons, the agency check host and `FormDraft` use `callAction` by convention, and a catch around `localStorage` or the clipboard is left alone.

## e2e spec imports

Not a plugin: Biome's own `style/noRestrictedImports`, in an `e2e/**/*.spec.ts` override, refuses `test` or `expect` imported from `@playwright/test`. `e2e/fixtures.ts`'s `page` fixture filters `getByText`/`getByRole`/`getByLabel`/`getByPlaceholder` by visibility so a spec stays Activity-safe under `cacheComponents` (ADR 20260801-cache-components-e2e-activity-migration), and a spec that imports the bare `test` silently loses it. Other names (`errors`, `type Page`) pass, as do the non-spec helpers that `fixtures.ts` itself imports. This was rule 1 of `check-e2e-fixtures.mjs`.

## screenshotMask

Refuses a `mask` or `maskColor` property (keyed, quoted or shorthand) in any object under `e2e/`. Moving text is frozen at its source, never hidden: the harness clock (`TEST_FROZEN_CLOCK`, `page.clock`), a named shop fact or a fixed seed makes a capture pixel-identical, and a masked capture cannot catch a regression in the very text it hides. A longer key (`maskedCount`) and the word in a string pass. This was a line in `.claude/rules/e2e.md` that nothing read. Tests: `scripts/lint-rules/screenshotMask.test.mjs`.

## staffDestination

Refuses, in the staff consumers of the destination registry (`ShopNav.tsx`, `ShopSectionNav.tsx`, `ShopIdentityMenu.tsx`, `command-palette-props.ts`, `src/components/search/`, `StaffSectionTabs.tsx` and the Inbox section's `layout.tsx` and `InboxTabs.tsx`), tests excluded: a string or template chunk that starts `/shop`, a template that is one substitution followed by static path text (`${root}/settings`), a hand read of a destination's `.suffix`, and `shopPath`. A destination goes in `STAFF_DESTINATIONS` (`src/lib/platform/staff-destinations.ts`) and its URL is `staffDestinationHref(staffShopRoot(shopSlug), staffDestination(id))`, so the nav, the phone dock and the palette cannot drift apart. A link to one record (`${root}/divers/${diver.id}`) passes. The scope is a file list because no name or prop marks a nav: `*Tabs` files also switch views of one page (`?what=`, `?view=`), `*Menu` files are row actions, and the settings rail keeps its own rows in `settings/settings-groups.ts`, a second list of settings pages. Tests: `scripts/lint-rules/staffDestination.test.mjs`.

## stripeWordWriter

Refuses an import, a re-export or a member read of `markCheckoutPaidBySessionId` or `applyInvoicePaid` anywhere under `src` except `src/db/money/` (the writers, their barrels and the authenticated reads `refreshCheckoutFromStripe` and `recheckCollectionReview`), the webhook's `src/features/money/payments/stripe-events.ts`, the checkout-recovery scan (`src/features/money/checkout-recovery/store.ts`, which reads each session back from Stripe first), `src/test/`, `*.test-support.ts` and tests. Paid state comes only from Stripe (ADR 20260723-payment-operation-intents): a return URL proves nothing, since anyone can type it, so a page or an action that wants a fresh answer calls `refreshCheckoutFromStripe` or `refreshOrderStatus`, which ask Stripe first. A staff hand mark (`setBookingPayment` through `payment-marks.ts`) is staff's word and is not read here. Tests: `scripts/lint-rules/stripeWordWriter.test.mjs`.

## minorUnits

Refuses `x / 100`, `x * 100` and `100 * x` under `src` (tests and seeds excluded) where `x` is a plain name, member chain or `Number(…)` whose name says money: `amount`, `cents`, `total`, `price`, `minor` or `fee`. A shop's currency may have no hundredths (yen, won), so the converters `minorToMajor` and `majorToMinor` in `src/lib/money/money.ts` read the currency's own fraction digits, and Stripe's figures go through `src/lib/money/payments/stripe-amounts.ts`; those two files are exempt. Percent arithmetic passes, because its operand is a parenthesised product or a `percent` name. The rule found the website setup reading a yen shop's prices as dollars (`src/features/ai/website-reading.ts` multiplied by 100, and the departure draft divided by 100); both now convert by the shop's currency (`website-setup.currency.test.ts`). Tests: `scripts/lint-rules/minorUnits.test.mjs`.

## integrationDrain

Refuses an import, a re-export or a member read of `dispatchDueIntegrationDeliveries`, `deliverZapierEvent` or `deliverQuickBooksEvent` under `src` outside `src/features/shop-setup/integrations/` and the hourly `/api/cron/integrations` route (tests excluded). An integration delivery crosses the open internet to a third party, so a write that enqueues one calls `dispatchIntegrationsAfterResponse()` (`dispatch-on-write.ts`), which drains in Next's `after()` once the response has gone; awaited inline it would put a staffer's button behind Zapier's response time (ADR 20260919-integration-delivery-is-write-driven). Mail a person waits on (a sign-in link, a password reset) is not an integration and is not read here. Tests: `scripts/lint-rules/integrationDrain.test.mjs`.

## eventScope and the mark door

`eventScope` also reads the two mark tables `markWithNewer` (`src/db/boarding/roll-call-order.ts`) hands back. The pair stays under one name ending in `Marks` (`const dockMarks = markWithNewer(seatMarks, "dock")`), and each query reads `dockMarks.mark` or `dockMarks.newer`, so a read of either names the shop like any other event-table read; a destructured pair, another name, a copy of one half, or `.mark` read straight off the call is refused. Tests: `scripts/lint-rules/eventScope.mark-door.test.mjs`.

## serverExport inside a function, and messages with quotes

`serverExport` also refuses a `"use server"` directive inside a function body, anywhere under `src` (tests excluded): an inline action is an endpoint no declaration reads, so it goes in a `"use server"` file as a declaration. The one that was inline, the staff sign-out, is now `src/components/sign-out-action.ts`, a hand-written export the rule names beside the other actions that run without a session. Tests: `scripts/lint-rules/serverExport.inline.test.mjs`.

A `\"` inside a `register_diagnostic` message garbles the rest of the message as Biome prints it (`"use seve\" file is a declaa	io`), so a message quotes with single quotes. Four rules (`eventScope`, `fakeLink`, `sentryImports`, `serverExport`) had printed garbled messages; `scripts/lint-rules/grit-messages.test.mjs` refuses an escaped double quote in any message and proves one quoted word prints whole.
## notFound in capability pages

Not a plugin: Biome's own `style/noRestrictedImports`, in a `src/app/(token)/**` override (tests excluded), refuses `notFound` from `next/navigation`. `src/app/not-found.tsx` ends in one button to the sales homepage, which is the wrong answer for a diver holding a dead waiver link; a capability page answers its own dead token with its expired-link card. The override repeats the `libphonenumber-js` pattern because a later override replaces the rule's options. `src/app/observability.routes.test.ts` keeps every capability page inside `(token)` (and under its `error.tsx`), so the override reaches them all. Tests: `scripts/lint-rules/capabilityNotFound.test.mjs`.

## noticeParam

`scripts/lint-rules/noticeParam.grit` refuses, in `src` outside `src/lib/platform/staff-notices.ts` and tests, a hand-built notice param: `$x.set("notice", …)`, `$x.append("notice", …)`, a `notice` key in a `new URLSearchParams({ … })` object, and a string or template chunk holding `notice=` at the start of a query (`` `${path}?notice=saved` ``, `path + "?notice=" + code`). Build the URL with `noticeUrl(path, code)` (`src/lib/platform/staff-notices.ts`): it encodes the value, and its `NoticeArg` parameter makes tsc refuse a literal code that is not lower-case kebab, which a hand-set param escapes. Tests: `scripts/lint-rules/noticeParam.test.mjs`.

## noticeLookup

`scripts/lint-rules/noticeLookup.grit` refuses, in `src` outside `src/lib/platform/staff-notices.ts` and tests, a computed read whose object's name holds `notice` (`NOTICES`, `noticeMessages(t)`) and whose key is `notice`, a name ending `Notice`, or a member `x.notice`. The code comes off the URL, so `?notice=constructor` walks a bare lookup onto `Object.prototype`; `noticeFromParam(code, map)` asks `Object.hasOwn` first. It reads names, so a map or a code under another name passes. Tests: `scripts/lint-rules/noticeLookup.test.mjs`.

## tokenNotFound

Refuses `<anything>.notFound()` under `src/app/(token)` (tests excluded), which is the namespace-import way around the `noRestrictedImports` entry that refuses the named `notFound` import there. A capability page renders its own expired-link card.

## trackerDoor

Refuses `runBounded`, `readBounded`, `runBoundedAsync` or `captureBoundedAsync` spawning `gh` with an argument array that starts `"issue"` or `"pr"`, in `scripts/**/*.mjs` outside tests and `scripts/tracker.mjs`. Those subcommands go through GitHub's GraphQL API, which answers 403 in Claude Code's cloud containers; `createTracker()` speaks REST through `gh api`. Tests: `scripts/lint-rules/trackerDoor.test.mjs`.

## testBudget

Refuses `test.slow()` and `test.setTimeout()` inside the body of one `test(…)` in `e2e/**/*.spec.ts`. The later call replaces the first, so a test carrying both states two budgets and keeps one; the CI shard summary judges each test against the budget it actually ran with (`scripts/e2e-budget-report.mjs`). Tests: `scripts/lint-rules/testBudget.test.mjs`.

## noFocusedTests

Biome's own `suspicious/noFocusedTests`, raised from a warning to an error: an `it.only`, `test.only` or `describe.only` left in a unit test, a script test or a spec makes the file run only that case, so every other test in it passes by not running. Tests: `scripts/lint-rules/noFocusedTests.test.mjs`.

## shopReadMemo and shopReadInAction

The public storefront (`src/app/s/**`) reads its shop once per render pass: the shell's brand, chrome and footer and the page each ask `shopBySlugCached`, because none can hand the row to the next and the pool holds five connections. `shopReadMemo` refuses a `getShopBySlug(…)` call there outside tests, `actions.ts`, `route.ts(x)` and `opengraph-image.tsx`, each its own request. `shopReadInAction` refuses `shopBySlugCached(…)` in a storefront `actions.ts`, which reads inside its own transaction and may re-read after a write. They replace the `shop-reads` guard; its count of three shell readers was dropped, since a reader removed is not a second read. Tests: `scripts/lint-rules/shopReadMemo.test.mjs`.

## noSkippedTests

Biome's own `suspicious/noSkippedTests` as an error: `it.skip`, `describe.skip`, `test.skip(…)` and Playwright's conditional `test.skip(condition, reason)`, in a test or at file level. A skipped test passes by not running; a flake is quarantined with a tag instead (`.claude/rules/e2e.md`). A spec that belongs to one job is chosen by `playwright.config.ts`'s `testIgnore` (the offline witness spec), and a state captured only in the exhaustive audit is registered only there. Tests: `scripts/lint-rules/noSkippedTests.test.mjs`.

## visualFilter

Refuses a string or template chunk carrying `?filter=` or `&filter=` in `e2e/visual*.ts`. A capture narrowed by a filter is cheap and catches less; the orders index once had 323 seeded orders, no pager and no baseline. Bound the page instead. A view that is its own state (the deleted-divers roster) takes `// biome-ignore lint/plugin/visualFilter: <why>` on the line above. Tests: `scripts/lint-rules/visualFilter.test.mjs`.

## adviceNeverGates

Refuses, in the modules that decide readiness, admission, roll-call readiness and medical review (`src/lib/boarding/readiness/**`, `readiness-summary.ts`, `roll-call-readiness.ts`, `trip-admission*.ts`, `src/lib/waivers/medical.ts`, `src/lib/public-site/referrals.ts`, `src/db/boarding/readiness/**`, `src/db/waivers/waivers-medical.ts` and the files split from it (`waivers-medical-holds.ts`, `waivers-medical-types.ts`); tests excluded), any identifier or string naming the crew's medical alert (`medicalAlert`, `medical_alert`, `medical-alert`) or the decompression card reminder (`exceedsNoDecoLimits`, `needsDecompressionCardReminder`, `decompression-reminder`). Both inform the crew and never gate (H-20261023-medical-alert-for-the, H-20261017-decompression-departure-reminds-crew). It replaces two tests that read those files as text, `medical-alert-never-gates.test.ts` and `decompression-reminder.composition.test.ts`. Tests: `scripts/lint-rules/adviceNeverGates.test.mjs`.

## interestBoundary

Refuses, on the seat's path (`src/db/bookings/bookings/**`, `src/features/bookings/seat-diver.ts`, `src/db/bookings/seat-locks.ts`, `src/db/trips/trips-queries.ts` and the board readers split from it (`trips-upcoming.ts`, `trips-sessions.ts`, `trips-week-board.ts`), both readiness folders and `src/lib/bookings/trip-admission.ts`; tests excluded), an import of an interest module (`interests`, `interest-*`, static, type-only or dynamic) and the interest tables' names (`interests`, `Interest`, `interestScope`, `interestAskedBy`). An interest reserves nothing (ADR 20261017-one-interest-with-a-scope). It replaces `booking-interests-boundary.test.ts`, which read those files as text. Tests: `scripts/lint-rules/interestBoundary.test.mjs`.

## schemaClock

Refuses `.defaultNow()` in `src/db/schema/**` outside `columns.ts` and tests. A column that defaults to now is `appNowTimestamp`, which keeps the database default for raw SQL and stamps a Drizzle insert with the app clock, so a row made under a pinned `DIVEDAY_CLOCK` carries that time. It replaces the source-reading case of `schema-clock-default.test.ts`; the behaviour cases stay there. Tests: `scripts/lint-rules/schemaClock.test.mjs`.

## digestBlindSession

Refuses the identifiers `listSessions`, `revokeSession`, `revokeSessions` and `revokeOtherSessions` in `src` outside tests. A session token is stored as its SHA-256, so those better-auth APIs can only hand back or match the digest; the handler refuses their paths (`DIGEST_BLIND_SESSION_PATHS`, proved in `auth-session-token.test.ts`). It replaces that file's walk of `src` for the names. Tests: `scripts/lint-rules/digestBlindSession.test.mjs`.

## shopIssuedOneDoor

Refuses `issueShopCertification`, `issueShopSpecialtyCertification` and `issueShopNitroxCertification` in `src` outside the roster's `course-actions.ts`, the writer `src/db/boarding/readiness/shop-issued.ts`, its barrel, `src/test/**` and tests. A shop-issued card is written only by a staffer's tap on that student's row of the course session's roster; a trip status change, a roll call closing or any other lifecycle event must never issue one.

## deskTableReader

Refuses the activity table (`activityEvents`) anywhere in `src` outside tests and the 28 files `biome.json` names for this rule (21 staff readers, the table's own schema file, three seed files, one test helper, and the export's `index.ts` and `tables.ts`; the diver's own copy in `diver-files.ts` and `shared-files.ts` stays refused). Every line in that table is the shop's own account or the desk's handoff, so a new direct reader names itself in the pull request; everything else goes through a staff reader. It keeps the reach `unfilteredTable` had over this table before the diver audience was removed. Tests: `scripts/lint-rules/deskTableReader.test.mjs`.

## deskLinesStayStaff

Refuses, in `src/app/s/**`, `src/app/(token)/**` and the modules that write to divers (`src/features/messages`, `src/lib/messages`, `src/db/messages`, `src/features/public-site`, `src/lib/public-site`, `src/lib/after-the-dive`, `src/features/after-the-dive/recap` and `recap-after-state.ts`, `src/features/money/checkout-recovery`, `src/features/gear/work-order-follow-up`) outside tests, the activity table (`activityEvents`), the staff readers `listTripActivity` and `pagedDiverActivity`, and any string naming `trip-read-marks`, `today-catch-up` or `day/shop-activity`. Every activity line is the shop's own account or the desk's handoff, so a diver-facing module that reached one would be an edit away from printing it. It replaces the source walk in `desk-lines-disclosure.test.ts`, whose behaviour cases stay. Tests: `scripts/lint-rules/deskLinesStayStaff.test.mjs`.

## selfContained

Refuses every import, re-export, `require` and dynamic `import()` in `src/lib/boarding/roll-call.ts` and `src/db/seed/identifiers.ts`. The first is compiled into the offline service worker, where one import that reaches `node:crypto` breaks the worker build while `tsc` stays green; the second is read by browser specs, which must not load the seed graph for a constant (the `e2e/**/*.spec.ts` override's `noRestrictedImports` refuses `../src/db/seed`, its `index` and `listed-shops`; tests: `scripts/lint-rules/seedImports.test.mjs`). It replaces the source-reading cases in `roll-call.test.ts` and `seed/identifiers.test.ts`. Tests: `scripts/lint-rules/selfContained.test.mjs`.

## demoIdentity

Refuses a string that is exactly the demo shop's slug (`"blue-mantis"`) or a dev login (`…@demo.invalid`) in `scripts/` outside tests. Each has one source, `src/db/demo/demo-shop.json` and `src/db/demo/dev-credentials.json`, which a script reads as JSON; a copy that fell behind once signed the contact sheet in as nobody. A route that contains the slug is not the slug. It replaces the source walk in `dev-credentials.test.ts`. Tests: `scripts/lint-rules/demoIdentity.test.mjs`.

## timeIdOrder

Refuses an `.orderBy(…)` in `src/db`, `src/features`, `src/app` and `src/lib` (tests and `src/db/export/index.ts` excluded) whose last two keys are a timestamp (any key naming a column that ends in `At`, raw SQL included) and then an `id`. Every `id` here is a `defaultRandom()` uuid: in production the clock decides, but under the frozen test clock every row shares one instant and the uuid decides the whole order, so a visual baseline re-orders itself on an unrelated commit (H-20260916-tiebreaker-user-visible-list). Put a key a person could predict between the two and keep the id last. An order nobody is shown (a cursor, an outbox drain, a seed picking its only row) takes `// biome-ignore lint/plugin/timeIdOrder: <why>` on the line above the timestamp key. The export is exempt because only `bookings.csv` and `buddy_teams.csv` are read by a person, and they carry their own keys. A comparator that ties on a timestamp has no signature this can read. It replaces the `time-id-order` guard; the guard read keys up to any arity, the rule reads orders of up to fourteen keys, more than any query here has. Tests: `scripts/lint-rules/timeIdOrder.test.mjs`.

## timeLastOrder

Refuses an `.orderBy(…)` in the same files as `timeIdOrder` whose last key names a column ending in `At` (wrapped in `asc`/`desc` or inside raw SQL; the rule reads the last column the argument list names, so `coalesce(${t.endedAt}, ${t.id})` passes). Rows that share one instant then come back in whatever order the planner picks, and they share one often: under the frozen test clock, inside one transaction, or when a person records four acts in one millisecond. Round 14 found four tests that passed only by that accident, once the test database had statistics. The fix is in the message. An append-only trail where what came first is the meaning orders by the time and then its sequence column (`activity_events.seq`, `buddy_team_events.seq`, `internal_notes.seq`; `inbound_messages` and `staff_replies` share `message_thread_seq`, so a diver's thread interleaves both halves in write order). A list a person sees ends on a key they could predict and then the id. A pick or drain nobody is shown ends on the id, which `timeIdOrder` then asks to be told about. `// biome-ignore lint/plugin/timeLastOrder: <why>` on the line above the timestamp key is for a read where a tiebreak would be a lie. A lone metavariable in a call's arguments binds the whole argument list in GritQL, so one pattern covers every arity, and an order spread from an array (`.orderBy(...keys)`) is read as one argument. Tests: `scripts/lint-rules/timeLastOrder.test.mjs`.

## statedPick

Refuses a query chain that ends in `.limit(1)` with no `.orderBy(` in it, or with an `.orderBy(` whose only key is an id column, in the code that builds the pictures and tests read (`src/test/shop-facts`, `src/db/seed`, `src/app/api/test`, `e2e`; tests excluded). Such a pick returns whichever row the planner meets first, or whichever uuid the seed happened to draw, and a visual baseline or a test changes for no visible reason (`.orderBy(gearReservations.bookingId)` sent out the wrong kit). The fixes are in the messages. It cannot see a pick made in memory (`rows[0]`, `rows.find(...)` over an unordered select); those stay a review point. Tests: `scripts/lint-rules/statedPick.test.mjs`.
## pagedOffset

Refuses a `.offset(…)` anywhere in production `src` that is not written inside an `offsetPage(…)` call (typed or not), tests excluded. ADR 20260803-one-pagination-model ended four paging grammars that had grown side by side, and the dive-site library later clamped `?page=` by hand with no answer for a page past the end, so a bookmarked `?page=9` drew an empty table under "Page 9 of 4". `offsetPage` (`src/db/platform/paging.ts`) is where the clamp, the last-real-page landing and the count beside the rows live, so the offset belongs in its `fetchRows`. A helper that took an offset from its caller is refused too, because the rule cannot see who calls it: return the query with `.$dynamic()` and page it inside `fetchRows` (the public reviews archive, `src/features/after-the-dive/reviews/store.ts`, was that shape and was the one live case). It does not see keyset cursors or a list that is never paged. Tests: `scripts/lint-rules/pagedOffset.test.mjs`.

## settingsPane

Refuses a `<main>` under `src/app/shop/[shopSlug]/settings/` (pages and skeletons, tests excluded) that is anything but `<main className={settingsPaneClass()}>`. Each settings page once spelled its own width and padding, so the column started at a different x and the eyebrow sat at a different height on each, and the back link and title jumped with every click in the rail. One pane class (`settings/_components/settings-pane.ts`) holds the column still; a change to it is a change to every settings page at once. It does not require a page to have a `<main>`. Tests: `scripts/lint-rules/settingsPane.test.mjs`.

## marketingEyebrow

Refuses a string, JSX string or template chunk anywhere in `src` (`.ts` and `.tsx`, tests included) that spells `font-semibold tracking-widest text-primary uppercase`, except in `src/components/ui/typography.ts`, where `MARKETING_EYEBROW_CLASS` is its one spelling. The legal pages once drew their eyebrow at 12px beside twenty others at 14px in eight files, each typing its own copy. It does not read comments. Tests: `scripts/lint-rules/marketingEyebrow.test.mjs`.

## emptyStateActionGap

Refuses an `mt-` class in a string, JSX string or template chunk inside the `action` attribute of an `<EmptyState>` in production `src` `.tsx` (tests excluded). The card already puts its action `mt-4` under the body, so an action that brought its own margin doubled the gap (35px where the card's rhythm is 16px on the schedule builder's empty board). Tests: `scripts/lint-rules/emptyStateActionGap.test.mjs`.

## statusMarkColumn

Refuses a `<span className="shrink-0">` whose first child is a `<StatusMark …>` in production `src` `.tsx` (tests and `src/components/ui/StatusMark.tsx` excluded). That hand-rolled column is what `StatusMarkColumn` names: a block holding one line of the row's text with the mark centred in it, so the row keeps a real baseline. A second hand copy is how the roster's rows ended up with bare marks. Tests: `scripts/lint-rules/statusMarkColumn.test.mjs`.

## dangerDisclosure

Refuses a `<details>` tag in production `src` `.tsx` (tests and `src/components/ui/disclosure.tsx` excluded) whose attributes carry `border-danger` or `bg-danger/`. A destructive disclosure is `DangerDisclosure`, one band with one outcome; a hand copy on the tag drifts from it. Tests: `scripts/lint-rules/dangerDisclosure.test.mjs`.

## menuPanel

Refuses a string, template, call or JSX attribute in production `src` (`.ts` and `.tsx`, tests and `src/components/ui/menu.ts` excluded) that holds `rounded-inset`, `shadow-lg` and `p-1` or `p-2` together. That is the menu panel, spelled once as `MENU_PANEL`; the identity menu, the When menu and the language picker each spelled it by hand and carried the same mis-nested corner. Tests: `scripts/lint-rules/menuPanel.test.mjs`.

## removablePhoto

Refuses an `<img>` or `<StoredPhoto>` in a production `src` `.tsx` file (tests and `src/components/RemovablePhoto.tsx` excluded) that also has a `type="checkbox"` attribute anywhere. A stored photo beside a checkbox is `RemovablePhoto`; the dive-site editor and the shop's logo each re-drew the cell and left the tick, caption or focus ring behind. Tests: `scripts/lint-rules/removablePhoto.test.mjs`.

## subTitleWrap

Refuses a template in production `src` (`.ts` and `.tsx`, tests excluded) that puts `text-balance`, `text-pretty`, `text-wrap` or `text-nowrap` after `${SUB_TITLE_CLASS}`, or `text-balance`/`text-pretty` before it. The rung owns its wrap (`text-pretty`), and two wrap utilities on one element are decided by stylesheet order, not by the order written. Tests: `scripts/lint-rules/subTitleWrap.test.mjs`.

## badgeMark

Refuses a drawn mark (`<svg>`, `<SiteMark>`, `<StatusMark>` or any `<…Icon>`) inside a `<Badge>…</Badge>` in production `src` `.tsx` (tests excluded) whose tag does not carry `self-center`. The pill aligns its items on their baselines, and a mark's baseline is its bottom edge, so an uncentred mark stands 2-3px above the word and makes the pill taller. Tests: `scripts/lint-rules/badgeMark.test.mjs`.

## tripActionGates

Holds who may run each action on a departure's page. Scoped to the fifteen action files `actions.authz.test.ts` reads by import (the roster's four, details, conditions, terms, series, crew, print, notes, course, departure note, the dock rider, and `src/app/actions/lost-items.ts`), it refuses: an import of `@/db/accounts/authz` or `@/lib/accounts/authz` (static or `import()`), any `canPerson…` identifier, a `"not-authorized"` string inside a `defineAction`/`defineAnswer` call, and a `gate: [ … ]` list anywhere. A declaration names its rule instead: `gate: tripConfigGate`, or `gate: "staff"` with `asks:` (a gate `run` may refuse on, through `ctx.allowed()` and `ctx.refuse()`) or `weighs:` (a gate `run` may only read, through `ctx.allowed()`), each a gate from `trips/[id]/trip-config.ts`. `defineAction` keeps what was declared (`declarationOf`), and `actions.authz.test.ts` files each export under the list its declaration puts it in, against the lists written in the test; `actions.authz.gates.test.ts` runs every gate for every seeded staffer. A `ctx.refuse()` in an action that declares no `asks:` does not type-check. Tests: `scripts/lint-rules/tripActionGates.test.mjs`.

## mockupFrame

Refuses a `<MarketingMockup>` in production `src/app` or `src/components` `.tsx` (tests excluded) whose `className` is computed (`className={…}`) or names a `rounded`, `border` or `shadow` utility, behind any variant. The mockup owns its frame (`frame="panel"` or `"screen"`): a second radius passed beside `rounded-panel` lost to stylesheet order and nested a 20px screen corner in a 40px bezel. Tests: `scripts/lint-rules/mockupFrame.test.mjs`.

## embedCredit

Refuses the `"shopChrome.credit"` key in a file under an `embed/` folder or named `Embed….tsx` (tests excluded) that does not render `<EmbedCredit>`. Every frame draws "Bookings by DiveDay" through `src/components/EmbedCredit.tsx`, the 44px target on its 16px line; the frames each drew it by hand as a 15px `text-xs` link. Tests: `scripts/lint-rules/embedCredit.test.mjs`.

## uiPrimitives

Refuses an import, re-export, side-effect import or `import()` of `@/db…`, `@/i18n…` or `@/lib…` (other than `@/lib/platform/motion`) in a module directly under `src/components/ui/` (tests excluded, and the two that still do: `ForgivingInput.tsx` and `forgiving-copy.ts`). `ui/` takes words, data and rules as props. Tests: `scripts/lint-rules/uiPrimitives.test.mjs`.

## fullScreenOverlay

Refuses `fixed inset-0` in a string, template or JSX text in production `src/app` or `src/components` `.tsx` (tests and `src/components/ui/layer.tsx` excluded). The full-screen scrim is drawn by `layer.tsx` alone, which owns its layer above the chrome bar. Tests: `scripts/lint-rules/fullScreenOverlay.test.mjs`.

## headerLayer

Refuses a string, template or JSX text in production `src/app` or `src/components` `.tsx` (tests, `src/components/chrome/` and `src/components/DemoBanner.tsx` excluded) that holds `absolute` or `sticky` beside a `z-30` or higher. In-page popovers and pinned panels stay under the chrome bar's `z-30`; the specialty panel at `z-30` painted over the shop's navigation. A `fixed` element is refused too when the same class list also says `absolute` or `sticky`. Tests: `scripts/lint-rules/headerLayer.test.mjs`.

## segmentedTrack

Refuses `rounded-inset`, `bg-surface-sunken` and `p-1` together in one string, template, call or JSX attribute in production `src` (`.ts` and `.tsx`, tests and `src/components/ui/segmented.ts` excluded). The segmented track is the recipe in `segmented.ts`; three hand copies carried the same mis-nested corner. Tests: `scripts/lint-rules/segmentedTrack.test.mjs`.

## typedCross

Refuses a typed multiplication sign used as a remove control in production `src` `.tsx` (tests excluded): JSX text that is only the sign, between two tags; `pendingLabel` set to it; or markup in a string with it alone between two tags. A remove control draws the close glyph (`DiveDayIcon` with `name="close"`). Tests: `scripts/lint-rules/typedCross.test.mjs`.

## shellTitleClass

Refuses `text-3xl font-bold tracking-tight` in a string, JSX string or template chunk in production `src` (`.ts` and `.tsx`, tests and `src/components/ui/typography.ts` excluded). The thread shell's title is `SHELL_TITLE_CLASS`, spelled once. Tests: `scripts/lint-rules/shellTitleClass.test.mjs`.

## doorPictograph

Refuses an `Extended_Pictographic` character (emoji and the dingbats a platform paints in colour) in a string, template, JSX text or regex in `src/components/account/` and the seven doors (`sign-in`, `onboard`, `forgot-password`, and the `verify`, `invite`, `reset-password` and `unsubscribe` token pages), tests excluded. A door's mark is drawn. Tests: `scripts/lint-rules/doorPictograph.test.mjs`.

## safetySurfaceHand

Holds ADR 20260901-diveday-reimagined, decision 1, over production `src/app` and `src/components` (`.ts`, `.tsx`, tests excluded) whose path names a safety or payment surface (`manifest`, `roll-call`, `rollcall`, `cert`, `waiver`, `order`, `payment`, `checkout` or `refund`, any case). It refuses an import, `import()` or string naming `components/illustration/` (files inside that folder excepted), and a coral token in a string, JSX string or template: a `bg-`, `text-`, `border-`, `fill-`, `stroke-`, `from-`, `via-`, `to-`, `ring-`, `outline-`, `decoration-` or `shadow-accent` utility (with or without a shade), or `var(--accent`. `accent-primary` and `accent-current`, the checkbox `accent-color`, pass. Tests: `scripts/lint-rules/safetySurfaceHand.test.mjs`.

## stripeDoor

Holds the one door to Stripe over production `src` (`.ts`, `.tsx`, tests excluded). It refuses an import or `import()` of `stripe` outside `src/lib/money/payments/stripe-client.ts` and the webhook's signature check (`src/features/money/payments/webhook.ts`); a string or template naming `api.stripe.com` or `connect.stripe.com` in a file that calls anything named `…fetch…(`, outside the client; and `new Stripe(` in the webhook. The client carries the key per call, the timeout and the no-resend rules a hand-built request skips. Tests: `scripts/lint-rules/stripeDoor.test.mjs`.

