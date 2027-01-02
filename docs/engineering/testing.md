# Testing

The strategy: what each layer is for, what runs when, and how a change chooses its tests. The
mechanics of each layer follow. A decision that changes a rule below edits its own row or line;
every other section stands.

## What each layer is for

| Layer | Tool, where | Owns | Never |
| --- | --- | --- | --- |
| Rules | Vitest `lib`, colocated `src/lib/**/*.test.ts` | every decision with a branch: cert gating, capacity, pricing, dates; the refusal case is mandatory | rendering |
| Properties | Vitest via `src/test/property.ts` (fast-check), colocated `*.properties.test.ts` | a rule stated once and attacked with generated cases: admission against readiness, readiness failing closed, money, capacity, roll call, nitrox, the clock ([below](#property-tests)) | re-implementing the rule inside the test |
| Model checks | Vitest `db`, `*.model.test.ts` | one safety rule proved in every reachable state of a small world ([below](#model-checks)) | a world too big to walk in seconds |
| Database | Vitest `db` on PGlite, `src/db/**/*.test.ts` | queries, transactions, erasure, reset | proving a race (PGlite is one connection) |
| Cross-shop sweep | Vitest `db`, `src/db/platform/cross-shop.sweep.test.ts` over `src/test/cross-shop/` | every exported `src/db` function that takes a shop, called as a second shop with the demo shop's ids: none of the demo shop's rows or marked names may come back or change; one that takes no shop says why in a `no-shop-ok:` line above it ([ADR 20261122](../architecture/decisions/20261122-cross-shop-sweep.md)) | a test written per function for tenancy |
| Real Postgres | Vitest + a `postgres:16` container, `src/db/*.postgres.test.ts` | every lock and race guard; the committed `drizzle/` set applying to a real server ([below](#the-real-postgres-suites)) | anything else |
| Component | Vitest `ui` + Testing Library, colocated `.test.tsx` | interactive widgets: what a person clicks and sees, by role and label | class names, server pages |
| Fetch boundary | Vitest + MSW, e.g. `src/features/boarding/offline/store.test.ts` | client code calling one of our own `/api/*` routes ([ADR 20260719](../architecture/decisions/20260719-msw-offline-sync-only.md)) | server-side providers |
| Request-level | Playwright's `request` fixture, or a route-handler unit test | redirects, sitemap, feeds, webhooks, status probes, refusals | a browser |
| Browser | Playwright, `e2e/*.spec.ts` | the [critical journeys](#critical-journeys) and the flows a change touches: the happy path plus the refusals that protect safety or money; found by role and message key | exact wording, layout, edge cases a rules test can carry |
| Screenshots | reg-suit + S3, `e2e/visual-*.spec.ts` | a surface's populated and trouble states, per [captures.md](../../.claude/skills/e2e-and-visual/captures.md): light at phone and desktop, dark at desktop only, plus print ([ADR 20260729](../architecture/decisions/20260729-reg-suit-visual-regression.md)) | proving behavior |
| Repo checks | `pnpm check:repo` (`scripts/check-*.mjs`) and the Vitest `guards` project | every rule that reads source: "every X has Y", no raw colour, one way imports | a single page's markup |
| Coverage floors | `@vitest/coverage-v8`, ci.yml's `coverage-floors` ([below](#coverage-floors)) | every branch of every safety file, taken by a test | a coverage target for the rest of the tree |
| Risk card | `scripts/risk-card.mjs`, ci.yml's `risk-card` ([guardrails.md](guardrails.md)) | the plain-words verdict on a stack: which areas changed, what protects them, what needs a person | blocking a merge (the jobs it reports on do that) |
| Breakage drills | `pnpm mutate` (`scripts/mutation/`), ci.yml's `mutation-diff` and weekly `mutation.yml` ([below](#breakage-drills)) | a test going red when a changed money or safety line is broken on purpose | proving a whole file correct; files outside money and safety |
| Nightly and weekly | `simulate-day.yml`, `persona-bots.yml`, ci.yml's schedule | a whole shop day, persona walks, real Postgres against what other branches merged | blocking a PR |

Almost every page in `src/app/` is an `async function Page()` reading the database directly, which
is the shape Next's own docs say Vitest does not support
(`node_modules/next/dist/docs/01-app/02-guides/testing/vitest.md`). Its mutations live in sibling
`*-actions.ts` modules, which a test imports and calls against a real database; the page's own
flow belongs in `e2e/` ([ADR 20260720](../architecture/decisions/20260720-vitest-plugin-rsc-evaluation.md)). MSW is for the rare client component that fetches one of our own routes.

**Expected values come from outside the code**: a known literal, a worked example or the spec. A test
that recomputes the answer the way the code does can never disagree with it.

**Mock the framework edge, never `@/db/*`.** A unit test may replace `next/*` (headers,
navigation, cache), the session, and provider HTTP (Stripe, email, SMS: `src/test/fakes.ts`);
the first four come from [the test harness](#the-test-harness), not a hand-written `vi.mock`. The
database is always real PGlite: a test that mocks `@/db/*` pins call shapes, breaks on a harmless
refactor and stays green when the query's contract drifts. Files that still mock it move to a real
database when touched; `src/app/s/[shopSlug]/trips/[id]/actions.gear-fit.test.ts` is the worked
example.

**Fixtures come from `src/test/`.** `db.ts` hands out the database (`fileScopedShopContext`,
`seededShopContext`, `fileScopedEmptyContext`, `unseededTestDb`; [below](#the-test-database-is-a-snapshot-not-a-boot)),
`fakes.ts` the providers, `staff-session.ts` a signed-in staff member, `frozen-clock.ts` the
clock, `source.ts` the tree a guard walks. Reuse an existing scenario helper in `src/test/` when
it matches the case; otherwise insert the minimal rows through the real database and schema.
For cross-tenant coverage, `src/db/export/index.test.ts` inserts a rival shop and person, then proves
each export contains only its own rows. There is no shared `factories.ts` interface.

**A rule over source is a guard.** A test that reads files to assert a rule lives in `check:repo`
or the `guards` project ([repo-checks.md](../agents/repo-checks.md)), never beside a component. A
class name, a marker order or a JSX count pinned in a unit test is a change detector: it fails on a
refactor and passes on a broken render. **A geometry fix is proven by a capture**, not a class
assertion: the screenshot shows the overlap gone.

**No automated accessibility scans in the suite.** The axe scans were removed
2026-10-24: the scans were the week's top
failure site and the product does not prioritize automated a11y (Aaron, 2026-10-24). Markup fixes
that are free still land: a name on a control, a label on an input, a real heading. The weekly
persona walk's axe probe went the same day, and `@axe-core/playwright` with it.

## The test harness

`src/test/harness.ts` owns the fakes almost every server test needs. A test file asks for them by
importing from it (`import { redirectedTo, signInAs } from "@/test/harness"`, or a bare
`import "@/test/harness"` when it needs only the database):

| Module | The fake |
| --- | --- |
| `@/db/client` | `getDb` resolves to this test's transaction on the file's `fileScopedShopContext()` (or `fileScopedEmptyContext()`); it throws when the file has none or two. It is a `vi.fn`, so a test on its own `seededShopContext()` still writes `vi.mocked(getDb).mockResolvedValue(db)` |
| `next/navigation` | `redirect` and `permanentRedirect` throw `Redirected` (`.to`, message `REDIRECT:<to>`); `notFound` throws `NotFound` (message `NOT_FOUND`); the client hooks are the real ones, unless the file imports [`@/test/client-navigation`](#the-client-navigation-hooks) |
| `next/cache` | `revalidatePath`, `revalidateTag`, `updateTag`, `refresh`, `cacheLife` and `cacheTag` are recording `vi.fn`s (the real `cacheLife` and `cacheTag` throw outside a cached scope); import them from `next/cache` to assert |
| `next/headers` | an empty request; `requestWith({ headers, cookies })` sets one and returns the cookie jar, which keeps what an action sets |
| `@/db/accounts/auth` | `auth()` returns the session `signInAs` set, `null` when signed out |

`signInAs(role)` signs in the seeded staff member who holds that role and can sign in (owner and
manager: Dana; instructor: Marcus; divemaster: Keiko; captain: Sal) and returns
`{ personId, shop, session }`. `signInAsPerson(personId)` signs in anyone with an active account.
The session's roles are the person's live roles; `{ claims: { roles, shop } }` forges a stale or
cross-shop token. `@/features/accounts/session` is **not** faked: `requireStaffSession`,
`requireShopSurface` and every `canPerson` run for real against the database, so a gate removed
from an action turns its test red. Every fake resets before each test.

**How the mocks are registered.** `src/test/setup.ts` reads the test file's source and, when it
imports `@/test/harness`, imports the harness before the file's own imports run. The harness's
`vi.mock` calls are therefore registered before anything loads `@/db/client` or `next/*`, whatever
order Biome sorts the file's imports into, and a file's own `vi.mock` of the same module still wins
because it is registered later. The harness itself loads only the request state at import; the
database fixture, the schema and the seeded cast load inside `getDb`, `signInAs` and
`signInAsPerson`, so a file that never reads the database or a session pays for none of them. A
file that does not import the harness pays one source read and none of its mocks, so pure unit
tests stay in the shared `lib` worker. `src/test/projects.ts` runs
every harness file isolated (`db` or `node`, never `dbShared` or `lib`), because the harness's
mocks are per file.

Before and after, a typical action test:

```ts
// before
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const { deletePromoAction } = await import("./actions");
// in each test
vi.mocked(getDb).mockResolvedValue(ctx.db);
vi.mocked(requireStaffSession).mockResolvedValue(staffSession({ shopId, shopSlug, personId }));

// after
import { redirectedTo, signInAs } from "@/test/harness";
import { deletePromoAction } from "./actions";
// in each test
await signInAs("captain");
```

A hand-written `vi.mock("@/db/client", …)` is refused outside the files still listed under
the `db-client-mock-ok:` tag, and a hand-written mock of `next/navigation`,
`next/cache`, `next/headers`, `@/features/accounts/session` or `@/db/accounts/auth` outside the files
listed under `harness-module-mocks` ([db-mocks](../agents/repo-checks/db-mocks.md)).

**The fake staff gate, for a file with no database.** A test of an action or page whose stores are
all faked has no seeded staff to sign in. It imports `@/test/fake-session` instead, which replaces
`@/features/accounts/session` for that file: `signInAtFakeGate(role, { personId, shop })` signs in
a made-up staff member of a made-up shop, `signOutAtFakeGate()` signs out, `revokeAtFakeGate()` keeps the sign-in but makes the live staff check answer no (an account disabled after sign-in), and every test starts
signed out. Only *who* is signed in is made up. A non-staff role is sent to `/sign-in`, another
shop's slug is a `NotFound`, `auth()` returns the made-up session, and a surface's permission gate
still runs the live check, so a test that needs one answered fakes `canPerson` itself or signs in
for real. The surface's connection is `getDb()`, so set a handle on it. Where the file has a
database and seeded staff, use `signInAs` instead: the fake gate refuses to run once the real
sign-in has been used in the same file. `src/test/setup.ts` loads it before the file's imports, and
`src/test/projects.ts` keeps its files isolated, the same way as the harness.

**The fake sign-in API.** A test of an action that signs someone in through better-auth imports `authApi` from `@/test/fake-sign-in`: `getAuth()` returns `{ api: authApi }`, whose `signInDiveDayCredentials`, `signInDiveDayMagicLink`, `completeDiveDaySignIn`, `cancelDiveDaySignIn` and `signOut` are recording `vi.fn`s that succeed by default (`{ pending: false, shopSlug: null }`, `{ status: "signed_in" }`, `{ cancelled: true }`); `signOut` also clears the harness's session. A test states a refusal or a second-factor step with `mockResolvedValueOnce` or `mockRejectedValueOnce(new APIError(…))`. Every test starts back on the defaults. It is loaded and kept isolated the same way as the fake gate.

**The fake rate limiter and caller address.** A test of an action that is throttled imports `@/test/fake-rate-limit` (bare, or for `checkRateLimit`, `checkRateLimitFailClosed`, `refundRateLimit` and `refuseRateLimit(retryAfterMs?)`) and, when the action reads the caller's address, `@/test/fake-request-ip` (bare, or for `CALLER_IP` and the `clientIp` spy). The three limiter functions are recording `vi.fn`s that allow by default, the rest of the platform module stays real, and `refuseRateLimit()` makes the file's next checks refuse; a test that asserts a key builds it with the real `rateLimitKey(…, CALLER_IP)`. Every test starts back on the defaults. Both load the same way as the fake gate, and the repo's mock count refuses a new hand-written mock of either module.

**The fake analytics.** A test of code that tracks an event imports `@/test/fake-analytics` (bare, or for the `trackEvent` spy) and asserts on the spy: `expect(trackEvent).toHaveBeenCalledWith({ name: "…", … })`. `trackEvent` is a recording `vi.fn` that does nothing by default, the rest of the platform module stays real, and every test starts with no calls. It loads the same way as the fake gate, and the repo's mock count refuses a new hand-written mock of the module.

**The fake request locale.** A test of a page or action that reads the request's language imports `@/test/fake-i18n-request` (bare, or for `setRequestLocale`, `setRequestFirstHandLocale` and the `requestLocale`, `requestFirstHandLocale` and `requestTranslator` spies). The three read `en-US` with no first-hand evidence by default, and `setRequestLocale("es-ES")` makes them (the translator included) answer Spanish; the rest of the i18n request module stays real. Set it in a `beforeEach` or inside the test: every test starts back on the defaults, so a call at the top of the file does not last. It loads the same way as the fake gate, and the repo's mock count refuses a new hand-written mock of the module.

**The fake next/server.** A test of code that schedules work with `after` or waits on `connection` imports `@/test/fake-next-server` (bare, or for the `after` and `connection` spies, `afterCallbacks` and `runAfterCallbacks`). `after` records its callback without running it, as a stubbed `vi.fn()` did; `await runAfterCallbacks()` runs what was recorded, in order, including callbacks those schedule, the way the platform does once a response is sent. `connection` resolves. The rest of the module (`NextResponse`, `NextRequest`) stays real, and every test starts with no calls and no callbacks; a test that needs another behaviour calls `after.mockImplementation(…)`. It loads the same way as the fake gate, and the repo's mock count refuses a new hand-written mock of the module.

**The fake Sentry.** A test of code that reports to Sentry imports `@/test/fake-sentry` (bare, or for the `captureCheckIn`, `captureException`, `captureMessage`, `init` and `captureRouterTransitionStart` spies). It replaces `@sentry/nextjs` (the SDK pulls in OpenTelemetry, so the real module is not kept) and fixes `SENTRY_DSN` at a test value, so the routes report. `captureCheckIn` answers `"check-in-id"`, the rest answer nothing, and every test starts with no calls. Assert on the spies, from the fake or through `import * as Sentry from "@sentry/nextjs"`. A test of the unconfigured path, or of the SDK loading on first use, resets the modules and calls `vi.doMock` per case instead; the repo's mock count refuses a hoisted `vi.mock` of either module and leaves `vi.doMock` alone. It loads the same way as the fake gate.

Test support lives in `src/test/` or in a `*.test-support.ts` file beside what it serves; `check:architecture` refuses a product file that imports from `src/test/`.

### The client navigation hooks

A component test that needs `useRouter`, `usePathname` or `useSearchParams` imports `@/test/client-navigation`: `navigateTo(pathname, search?)` sets what the two read hooks return, and `router` is the one `useRouter()` returns, with recording `push`, `replace`, `refresh`, `back`, `forward` and `prefetch` and a settable `bfcacheId`. Before each test the place is `/` with no query, nothing is recorded and `bfcacheId` is `_b_0_`; `useSearchParams()` keeps its object until the next `navigateTo`, as Next's does. `src/test/setup.ts` loads it the way it loads the harness, so it opens no database; in a file that imports both, `redirect`, `permanentRedirect` and `notFound` stay the harness's (both modules build them from `serverNavigation()` in `src/test/harness-state.ts`).

```ts
import { navigateTo, router } from "@/test/client-navigation";

beforeEach(() => navigateTo("/shop/blue-mantis/orders", { status: "paid" }));
// in a test
expect(router.replace).toHaveBeenCalledWith("/shop/blue-mantis/orders", { scroll: false });
```

## Property tests

A property is one sentence that must always hold, checked against hundreds of generated inputs
(ADR [20261122-property-tests-with-fast-check](../architecture/decisions/20261122-property-tests-with-fast-check.md)).
`property(name, arbitraries, predicate, { runs })` from `src/test/property.ts` registers it: 300
runs by default, `FC_RUNS=<n>` multiplies them for a longer hunt, `FC_SEED=<n>` replays one exact
sequence. A failure prints the shrunk counterexample and the rerun command
(`FC_SEED=<n> pnpm test <file>`); it is a real counterexample, never a flake to retry. The shared
arbitraries (`arbDay`, `arbCents`, `arbMoment`, cards and requirements) are anchored on the frozen
clock. A property calls the real function, states its rule in a comment above it, and was seen to
fail against a broken copy of that rule; one that cannot fail is deleted.

| Rule | File |
| --- | --- |
| Admission never refuses an item readiness would clear | `src/lib/bookings/trip-admission.properties.test.ts` |
| Readiness fails closed: no configuration blocks; only a verified card at the level clears; only a verified, confirmed specialty card and a verified nitrox card clear their gates; adding a card never blocks; an uncleared medical blocks; a minor's solo release blocks (by date of birth or the booker's "Under 18"); the guardian rule changes exactly on the 18th birthday on the shop's calendar day; a training mark never lowers a level the trip set; courses in training or ended never clear; under the course minimum age blocks; every blocker is a typed code | `src/lib/boarding/readiness.properties.test.ts` |
| A zero-decimal currency is never divided by 100; minor units round-trip | `src/lib/money/money.properties.test.ts` |
| A discount stays between 0 and the price and never rises with the discount; 100% is free; a settled total splits to exactly itself with no share above its ask | `src/lib/money/payments/settlement.properties.test.ts` |
| The percent fee is between 0 and the volume and monotonic in it | `src/lib/money/billing/pricing-plans.properties.test.ts`, `src/features/money/fee-comparison.properties.test.ts` |
| A cancellation refund never exceeds what was paid and moves money only before the stated deadline; a sequence of external refunds never exceeds what was paid | `src/lib/money/deposits.properties.test.ts`, `src/lib/money/payment-marks.properties.test.ts` |
| A part's net of refund is between 0 and the part and the parts never sum above what was kept | `src/features/money/trip-money/rules.properties.test.ts` |
| A trip-credit balance parses only to a safe integer | `src/lib/money/trip-credit.properties.test.ts` |
| A payment status only moves forward: nothing non-final follows refunded or waived except new money taken by hand after a refund (paid or deposit paid), a provider payment that gave money back is not put back, and a refund or waive is allowed from anywhere; the locked writer agrees for every pair | `src/lib/money/payment-transition.properties.test.ts`, `src/db/money/payments.test.ts` |
| Seating counts everyone against the boat and only divers against the divers-only limit; the manifest's over-capacity counts every boarded passenger and its boat over-capacity boarded crew too; after a dive anyone unanswered or not back is unaccounted for; the divemaster gap is right for a given diver count (that callers pass divers only is their SQL, not pinned); a full boat shows no open seats | `src/lib/bookings/participant-types.properties.test.ts`, `src/lib/boarding/manifests.properties.test.ts`, `src/lib/trips/trips.properties.test.ts` |
| Roll call converges in any order and with repeats; a conflict stays one until reconciled; accounted for means unconflicted, stated, and aboard after a dive; agreeing statements merge; replay puts dependencies first; a retry has the same intent key | `src/lib/boarding/roll-call-causality.properties.test.ts` |
| Only 22 to 40% O2 has a MOD, which is the deepest whole metre and foot within the ppO2 ceiling and never deepens as O2 rises; a typed fill is air or a whole 21 to 40, never rounded | `src/features/safety/nitrox-mod.properties.test.ts` |
| The departure phase never moves backward; `hasSailed`/`hasReturned` are monotonic; occurrence dates are strictly increasing, complete, and two rolls equal one | `src/lib/trips/departure-clock.properties.test.ts`, `src/lib/trips/trips.properties.test.ts`, `src/lib/trips/recurrence.properties.test.ts` |

**Not pinned by a property**: capacity under
concurrent bookings (the booking transaction and the real-Postgres suite), "a clock never decides"
in roll call (`RollCallEvidence` carries no timestamp, so the type pins it) and "a caller's MOD is
never trusted" (`nitroxModFor` takes only the mix), a fill needing a verified nitrox card
(`authorizesNitroxFill`, SQL in `src/db/gear/nitrox.ts`), and a course's required forms
(`courseForms`, not generated). A recreational card does not expire
(ADR 20260821-a-card-does-not-expire), so readiness has no card-expiry boundary to pin; the guardian
birthday is the date boundary it has. `netOfRefund` floors each part and is not a conserving
split; `allocateSettledTotal` is.

## Model checks

A model check proves a rule over **every** state a small world can reach, where a property samples
and an example picks one. `src/db/bookings/seat-capacity.model.test.ts` is the first: three guests
(two divers, a snorkeler), two departures (two places with one diver's seat; one place), and the
four moves that change who holds a seat (book, cancel, restore, move). It walks all 107 reachable
states and 500 steps through the real booking code on PGlite, each step inside a savepoint that is
rolled back, and asserts two things: the code accepts or refuses exactly as a twenty-line model
says, and no state seats past either limit. The inline snapshot pins the state and step counts, so
a door that stops being explored fails the test.

A door that multiplies the states gets its own small world, not a seat in the first one: the
diver-or-snorkeler change walks one departure (108 states, 432 steps) with no move. Both worlds
together took 50 seconds as one and take 12 as two.

`src/lib/bookings/trip-admission.model.test.ts` proves "admission never refuses someone readiness
would clear" over a grid rather than a walk, because both gates are pure. One grid crosses every
participant type, trip demand (level, Deep, nitrox, default or chosen), site demand, level card
(sighted, awaiting the agency, a numberless claim), Deep and nitrox card, form declaration, course
ahead and training mark: 518,400 cells, 354,112 cleared, 55,542 refused. The other crosses every
age band, "Under 18" box, waiver, medical answer, payment, identity doubt and public or staff
seller on a charter and on two course sessions (the course's card and age gates included): 145,152
cells, 22,944 cleared, 14,112 refused. A cell readiness clears and the sale refuses fails the test
and is printed. Both run in about four seconds.

`src/app/shop/[shopSlug]/trips/[id]/roster-payment-actions.model.test.ts` walks one $120 seat
through the real roster payment action (seven hand marks, by an owner and by a captain) and the
real webhook writer (`setBookingPaymentIfNotFinal`, an online charge and an online deposit), four
moves deep. The walk runs as seven tests, one for each first hand mark and then any move,
so that each finishes well inside its time limit; the test file holds each one's counts. A ledger kept beside the walk counts money in
and money back, and every step must keep the row's held money at or under what came in less what
went back, never below zero, the manual part inside the whole; a captain never lands a write-off
or lowers cash held; a hand mark lands only a hand status (or a part refund); a webhook never moves
a status the transition table refuses. What an owner may do that the table refuses (reopen a
refunded or waived seat) is pinned in the test's counts, as is the most money the seat ever held. Each
step runs in a savepoint through `walkEveryState` (`src/test/model-walk.ts`), the walker the seat
model uses too.

The order money arrives in has its own walks, driven by `src/test/seat-money-model.ts` over the real
writers in `src/test/seat-money-world.ts`: a deposit checkout, a balance checkout, an invoice paid
online or at the desk, cash, a dive package, refunds that land or fail, cancel, put back and return
by hand. `payments.two-checkouts.model.test.ts` (`src/db/money/`) walks one seat four moves deep (440
states, 800 steps) and beside a dive package (10 states and 31 steps; 153 and 309);
`payments.checkout.model.test.ts` walks two seats sharing a deposit (730 states, 1,335 steps). A
plain tally of captures, refunds and cash says what the shop holds, and every step compares it with
the seats, plus payments waiting for the desk, plus failed refunds waiting for a seat, less refunds
not yet matched to one. Where the app disagrees the step carries a fault name, the walk stops there
and the snapshot counts it; a mismatch with no name fails the walk and prints its order. Each named
fault also has its shortest order as a case of its own, which fails once the fault is fixed: delete
the case and the name in that change. Every step without a fault also checks what each payment is
recorded as holding (`source_held_cents`) against the seat and the tally; each fault case records
that sum as `sourcesSay`. The two files take about 100 seconds together.

Every test on a file-scoped database ends with the same check over whatever it wrote
(`src/test/seat-source-check.ts`): at each entry, a seat's payments must add up to its total. A test
of a known fault says so with `sourcesDisagreeBecause`, which itself fails once they agree.

`src/db/boarding/manifests/roll-call.model.test.ts` puts two guests (one cleared to board, one with
an unsigned waiver) and one crew member on a boat that left ten minutes ago, and walks the real
rail writers (`recordRollCall`, `recordCrewRollCall`, their undo) and the desk's (`turnBookingAway`,
`markBookingNoShow`). At departure, three moves deep: 72 states, 260 steps, 58 refused. After the
dive, with everyone boarded first: 27 states, 108 steps, none refused. On every state the
manifest's physical head count equals the people the model has aboard, no turned-away row reads
boarded, the desk never releases someone the rail has on the water, nobody boards past readiness,
and the after-dive checkpoint reads complete exactly when nobody is still out.

The seat doors the first model lacks each have a small world named after the file they protect.
`src/db/bookings/seat-capacity.dock.model.test.ts`: a two-place boat ten minutes past its start,
three divers, and the dock's doors (book a walk-up, cancel, restore, mark a no-show, They're here,
Try again): 192 states, 1,014 steps, 30 refused. Each seat's open sighting is part of the state:
They're here takes the seat when the boat has room and otherwise waits, holding the next place
against a sale; no state seats past the boat or has two sightings waiting. A one-place boat with
two divers walks the turn-away instead (72 states, 255 steps, 24 refused): after the start the
diver stays ashore whatever the desk taps. The walk found a release that left an old sighting
open, so the next settle put a no-show back on the boat; a release now spends the seat's open
sightings (`spendSightingsOfReleasedSeat`).
`src/db/trips/trips-queries.model.test.ts`: a hull for three people with a two-passenger
certificate, three divers and two crew who can be rostered on and off: 104 states, 520 steps, 48
refused; a seat is granted exactly when one more passenger fits the certificate and, with the crew
aboard, the hull. Rostering crew is never refused, so states over the hull are reached and no seat
is granted from them.
`src/db/bookings/seat-capacity.boat.model.test.ts`: a Discover Scuba session on a hull for six with
a four-passenger certificate, three students and a snorkeler, two instructors and a captain who can
be rostered on and off: 96 states, 672 steps, 92 refused. Every passenger and crew member counts
against the hull; only students count against the two-per-instructor ratio. A seat is granted
exactly when both have room; a crew change is refused only when it would leave no instructor, so
states over the places and over the ratio are reached and no seat is granted from them.
`src/db/bookings/bookings/create.model.test.ts`: a three-place boat with two divers' places,
two parties (two divers; a diver and a snorkeler) and two lone guests booked and cancelled: 9
states, 36 steps, 12 refused; a party lands whole or not at all.
`src/db/bookings/seat-capacity.hold.model.test.ts`: a three-place boat, a two-seat public party
under a group hold and two walk-ins: the hold runs out, a seat is paid (before or after the
deadline), the shop tick runs, walk-ins book and cancel: 37 states, 120 steps, 9 refused. The
party lands whole or leaves no seat; a paid seat keeps its place; a seat whose hold ran out still
counts until the next sale on the boat or the sweep cancels it, and that sale then measures the boat
without it.

Add a move to the model when a new door can take or free a seat. Write a second model only for a
rule with few moving parts and a high cost of being wrong; the world must stay small enough to
finish in seconds. It proves nothing about two connections racing: that stays with
`bookings.postgres.test.ts`.

## How a change decides its tests

1. A new rule or branch: a rules test, the refusal included. Always.
2. New stored data: a database test. If it locks or can race: a real-Postgres test.
3. A new or changed flow: extend the spec that walks it; a new spec file only for a new kind of
   user or a new entry point. A new journey a shop could not run a day without gets a row in
   [Critical journeys](#critical-journeys).
4. A new screen or state: a capture in its feature's `e2e/visual-*.spec.ts`, in the matrix above;
   [captures.md](../../.claude/skills/e2e-and-visual/captures.md) says which states earn one.
5. A wording-only change: no new test.
6. A redirect, feed, webhook or probe: a request-level test.

Safety-critical logic (manifests, roll call, readiness, cert gating, medical, waivers, nitrox,
erasure) merges with tests for the failure paths, not only the happy path.

## Critical journeys

The walks a shop cannot lose, each with the browser test that proves it. This list is the e2e
floor, not "every important flow" (testing review decision 2, 2026-10-14):
`pnpm check:repo critical-journeys` (in `check:repo`) fails when a row's spec is gone or its test is
renamed, deleted or statically disabled. Comments and quoted examples cannot satisfy a row; skipped
suites, skip hooks, callback skips, expected failures and quarantine tags are rejected. This source
check cannot prove fixture-driven runtime outcomes; the browser run supplies that evidence.
Renaming a journey's test renames its row in the same change.

| Journey | Spec | Test |
| --- | --- | --- |
| A diver books a seat | `e2e/booking.spec.ts` | full loop: staff schedules, visitor books, staff sees the roster |
| A diver pays online at booking | `e2e/booking-shopfront.spec.ts` | a diver's card payment at booking settles their Pay step |
| A full boat takes a wait list, not a seat | `e2e/booking.spec.ts` | a full boat lets a diver join the wait list without taking a seat |
| The charter's gate refuses a booking | `e2e/trip-admission.spec.ts` | the public trip page states what the charter requires above the form, and says so again when the booking is refused |
| A diver signs a waiver with a medical yes | `e2e/waivers.spec.ts` | one waiver button sends a resumable link and a medical yes surfaces follow-up |
| A minor's waiver needs a parent | `e2e/guardian-co-signature.spec.ts` | a minor's release asks for a parent, refuses without one, and names who co-signed |
| Staff verify a certification | `e2e/certifications.spec.ts` | staff captures and verifies level and specialty certifications before either can be trusted |
| The counter checks a diver in | `e2e/check-in.spec.ts` | counter check-in finds a diver's boat, confirms live readiness, and keeps blocked rows out of the line |
| Roll call on the live manifest | `e2e/manifest.spec.ts` | live manifest retains blocked divers and records an explicit not-boarded result |
| Roll call offline | `e2e/manifest.spec.ts` | captain saves the full checkpoint manifest, reloads it offline, and records roll call |
| Offline roll call reaches the shop | `e2e/manifest.spec.ts` | roll call marked offline warns until the phone is back, then reconciles |
| A canceled booking flags its refund | `e2e/refunds.spec.ts` | canceling a paid counter booking inside the free-cancellation window flags a manual refund |
| Staff sign in and out | `e2e/auth.spec.ts` | staff sign-in lands on the shop dashboard and sign-out locks it again |
| A role is refused what it may not touch | `e2e/role-permissions.spec.ts` | the daily crew (captain) is denied money, legal, deletion, and trip config |
| One shop never reaches another's | `e2e/tenant-isolation.spec.ts` | a second shop's owner reaches none of Blue Mantis's staff surfaces |
| A diver prepares from their own link | `e2e/readiness.spec.ts` | a booked diver's readiness page lets them act and answers its questions |
| A deleted diver can be erased | `e2e/divers.spec.ts` | erase is absent on a live diver's record and appears once they are deleted |
| The shop exports its data | `e2e/export.spec.ts` | staff download the whole shop as documented CSVs |

## User stories

[product/stories/](../product/stories/README.md) writes down what each persona can do, one id per
story with a plain "Done when" list. A test claims a story with `// story: ID` on the line above
it, in `e2e/` or `src/`; `pnpm check:repo stories` (in `check:repo`) fails on a story nothing proves and
nothing owns, and on a marker naming a story that does not exist. `pnpm stories` prints the
coverage report. A behavior change edits its story in the same PR.

## What runs when

| When | What runs |
| --- | --- |
| Before a commit | the guard you touched, `pnpm lint`, `pnpm typecheck`, `pnpm test <file>`; a changed flow's specs; a changed surface's captures in light (the **verify** skill) |
| Before a push, optional (CI is the gate) | `pnpm verify --push`: regen and a clean tree, check:repo and `guards`, every source-reading test, `vitest related`, and the specs `pnpm verify --plan` names ([verifying.md](../agents/verifying.md#the-pre-push-gate)) |
| Every pull request | repo checks, lint, typecheck (one job), all unit tests (6 shards) with the coverage check, the breakage drills when a money or safety file changed, the build, every Playwright spec (6 shards), the light-mode captures `visual-affected` selects (up to 8 shards, 7 for every light capture), the fast lane; real Postgres when `src/db/**`, `src/features/**`, `drizzle/**`, the Postgres test harness or `ci.yml` changed |
| Push to `main` | all of the above with every capture, light and dark: the next baseline |
| Nightly | real Postgres (ci.yml's schedule), the one-day simulation, quarantined tests and the flake hunt (`e2e-nightly.yml`), the follow-up scan |
| Every 3 hours | the public schedule canary (`public-schedule-canary.yml`): the marketing pages answer and the demo shop's schedule draws a trip |
| Weekly | CodeQL (`codeql.yml`, Mondays 05:30 UTC) and the mobile behavior lane (`mobile-behavior.yml`); both return to daily at the first real booking (#2987) |
| Weekly | the persona walk, the shard-duration refresh, the whole-file breakage drills (`mutation.yml`, Sundays 04:00 UTC) |

**Canceling a run stops its jobs.** Postgres, CI verdicts and the infra comment and deploy jobs use
`!cancelled()` at job level so failed or skipped dependencies do not suppress needed work, while
canceling a superseded or closed PR run releases its runners. Artifact and cleanup steps can still
use `always()` inside a job; skipping is transitive, so every downstream job carries its own
clause ([ADR 20260812](../architecture/decisions/20260812-skip-propagation-is-transitive.md)). `scripts/ci-cancellation-workflow.test.mjs` covers cancellation,
nightly execution, skipped dependencies and the infra deploy prerequisites.

**A scheduled run that goes red files itself.** `simulate-day.yml`, `durations-refresh.yml`,
`public-schedule-canary.yml`, `e2e-nightly.yml`, `mobile-behavior.yml`, `restore-drill.yml`,
`ci-health.yml` and `deploy-gate.yml` (after each main CI run) end with
`node scripts/workflow-alert.mjs`: a red run on the default branch opens one `ci-red` +
`needs-triage` issue in the follow-up format, each later red run comments on it, and the first
green run closes it. A manual run on another branch files nothing. A job that hits its own
`timeout-minutes` concludes `cancelled` and files nothing, so a long step carries a shorter step
timeout of its own, which fails the step instead.

**Flakes.** Playwright runs `retries: 0` locally and in CI, so a flake fails the run that meets it.
One exception, decided 2026-10-16 (#2633): a functional or visual shard may rerun its failed tests
once with `--last-failed` when `scripts/e2e-retry-policy.mjs` proves every initial failure from the
structured Playwright report. Proof is the visual screenshot probe's explicit wedge error, or a
timed-out test's own `browser-activity` attachment with the renderer probe verdict. Mixed ordinary
failures, missing evidence, global errors and unexecuted tests keep the shard red. Both attempts'
JSON reports and attachments are retained; duration and budget consumers keep the initial report.
A second exception, decided 2026-10-23 (H-20261022-visual-rerun-on-main), on main only: a visual shard reruns its failed
captures once whatever the cause, because a failed shard on main publishes no screenshot baseline
and blinds visual review for every branch. A capture that passes only on that rerun is filed as a
`needs-triage` issue naming its spec (`scripts/visual-flake-issue.mjs`, CI's `visual-flakes` job),
or comments on the one already open. Pull requests keep the wedge-only rule above.
A failing or flaky test is part of the work that meets it, even when unrelated: fixed, after
searching open PRs for a fix in flight, or quarantined; never skipped, never given a wider timeout
(AGENTS.md, testing review decision 4).

- **Flaky needs evidence**: it failed and passed on one sha with no code change, or failed in the
  nightly flake hunt.
- **Quarantine** is the tag `@quarantine` (in the title or the `tag:` option) with, on its line
  or the four above, `// diveday:quarantine #<open issue> until <YYYY-MM-DD>: <what flakes>`.
  `pnpm check:repo e2e-hygiene` refuses a tag without both, an expiry more than 7 days out, an expired
  one (so a lapsed quarantine turns every branch red the next day), and more than 3 at once. The
  fix removes the tag; the date is never moved.
- **Where it runs**: `playwright.config.ts`'s `grepInvert` leaves quarantined tests out of every
  PR, push-gate and local run. `.github/workflows/e2e-nightly.yml` sets
  `DIVEDAY_RUN_QUARANTINE=1` and runs them every night, then runs each spec that failed on CI in
  the last 7 days five times (`--repeat-each=5`, `scripts/e2e-recent-failures.mjs`, at most 8
  specs), rerunning the tests that failed by title (`--grep`) rather than every test in those
  files; a failure whose title is unreadable is named in the summary and not rerun (its whole file, five times, timed the step out: #4959). The history reader paginates failed workflow runs, Playwright and visual jobs, and their
  annotations. It resolves helper-thrown failures from the reporter title's spec identity and
  reports the inspected run count and date window. Authentication, API and partial-page failures
  fail the hunt explicitly. An empty result means no existing spec was identified in those
  annotations; it does not establish an exhaustive clean history.

The warm-departure inherited-scroll quarantine (#4183) was removed after
[pinned Linux proof run 42799947659](https://github.com/AaronBuxbaum/diveday/actions/runs/42799947659)
on [commit 45422ba6c](https://github.com/AaronBuxbaum/diveday/commit/45422ba6cd76ca7e9b9beca24c495658a0bed805).
Playwright 1.65.0 used Chromium 158.0.8127.18, revision 1254. Removing only #4201's exact four
installed Next 16.4.5 additions caused all three delayed-warm repetitions to fail the unchanged
scroll assertion: 157px received, at most 69px allowed. Each final-click timeline showed 56px root
padding, a Fragment top of 96px, and a pending intent consumed at the short fallback's 69px
maximum before page growth restored 157px. Three valid traces and the clipped-heading screenshot
corroborated the timeline. Original file hashes and modes were restored and verified before a
clean rebuild. The owner journey, delayed-warm regression (including Back/Forward) and zero-clamp
regression then each passed five times, without retries. Their assertions and ordinary hash/form
coverage are unchanged. The one-off proof workflow mode and observer were removed after review;
the historical commit preserves the controlled reproduction without a permanent diagnostic lane.

## Selection

What a diff runs is decided by reading it, at two places:

- **Captures on a pull request**: `scripts/visual-affected.mjs`, in ci.yml's `visual-plan`. It
  follows each changed declaration by name (`scripts/symbol-reach.mjs`: through imports, barrels
  and re-exports, not whole files) to the routes that render it, a changed message key to the
  modules that name it, a `public/` asset to the code that names its path, and picks the captures
  that visit those routes plus a fixed smoke set; an edit inside an `e2e/visual-*.spec.ts` or a capture
  helper picks the captures it touched. A schema edit is followed from the tables it changes to the
  modules that read them, and a seed scenario's (`src/db/seed/<scenario>.ts`) from the tables it
  writes, never through a seed module (the demo action that runs the seed is on every public page).
  It captures everything for the capture harness, the seed's orchestrator (`src/db/seed/index.ts`), the
  catalog seed, a stylesheet, a root config or renderer dependency, a module every page runs (the
  proxy, the service worker), and its own plumbing (`ci.yml`, the setup action, these scripts).
  **A pull request captures light mode only** (`--light-only`, 2026-10-24: dark was 339 of 836
  captures and a third of the capture time) unless the diff touches a colour token or theme module
  (`THEME`: `globals.css`, `brand.ts`, `BrandStyle.tsx`, `_brand/colors.ts`, `postcss.config.mjs`);
  a push to `main` captures both. The accepted risk is a dark-only regression first seen on main's
  run. The `visual-all` label forces everything, dark included; every surface not captured is
  copied from the baseline before the compare. Locally, `--grep <file>` writes the light-mode
  Playwright grep for the same selection.
- **Specs before a push**: `scripts/e2e-affected.mjs`, run by `verify --push`. *Strong*: a spec or
  helper the diff edits, a spec quoting text the diff removed (a seeded name included), a spec
  reading an en-US key whose value changed by its full dotted key, a spec naming a seeded record
  or seed constant on a changed seed line when at most three specs name it, a spec visiting a
  route whose own directory changed. *Smoke*: five tests (booking, a waiver, check-in, roll call offline, sign-in)
  whenever the app changed. *Reach*: specs visiting a route the changed names reach, ranked by how
  much of the diff's vocabulary they name, run while they fit the time budget. `--commit <sha>`
  replays one commit, to score the selector against what CI caught.

**One `capture()` is three images** (four for a `TABLET_SURFACES` name): light at 390 and 1280
(and 820 for a tablet surface), dark at 1280 only (`DARK_VIEWPORTS` in `e2e/visual-viewports.ts`);
`captureStickyFoot()` follows the same rule and the phone fold capture is light only. A full run is
912 images, down from 1,218. The accepted risk is a dark-only defect that shows only at phone
width.

The mobile behavior lane (`.github/workflows/mobile-behavior.yml`) runs weekly (Mondays), on manual
dispatch, and on a pull request that touches the worker, the offline Deck and store, the tab bar,
the web app manifest or the live manifest's roll call (the workflow's `paths` list), outside PR
shards. `playwright.mobile.config.ts` runs only `e2e/mobile*.spec.ts` under touch Chromium (Pixel 7)
and mobile WebKit (iPhone 13). Tests assert the engine and touch/mobile context and use real taps
for public navigation, booking, guardian signature, offline manifest save/reload/reconciliation,
an installed-app launch with no signal, and a live Deck tap that loses signal. The frozen clock, isolated worker databases and provider isolation
come from the normal fleet. WebKit gets no Chromium launch flags. Failures retain screenshots
and traces and open a `ci-red` issue; the first green run closes it.

Run `pnpm e2e:build`, then `E2E_WORKERS=1 pnpm exec playwright test --config playwright.mobile.config.ts`.
Install engines with `pnpm exec playwright install chromium webkit` (Linux also needs
`--with-deps`). This is browser/device emulation, including mobile input and storage behavior;
real iOS Safari verification remains a separate manual release check. Chromium screenshot
baselines continue through the normal config unchanged.

CI's normal Playwright shards exclude `e2e/mobile*.spec.ts`; `e2e/pixel-probe.spec.ts` runs on `main` and when
the probe, its spec, `e2e/fixtures.ts`, `globals.css`, a dependency or `ci.yml` changed
(`changes.pixel_probe`).

### Where a visual shard's time goes

Measured 2026-10-24 on shard 1/8 of the full list (104 tests, one worker, a shared 4-core box)
with `e2e/visual-timing-reporter.ts`:

| Item | Seconds | Share of wall |
| --- | --- | --- |
| Wall | 1,336 | 100% |
| Sum of test durations | 1,285 | 96% |
| Outside any test (server boot, global setup's migrate and seed, browser warm-up) | 52 | 4% |
| `demoReset` before every test | 479 | 36% |
| `privateShop` (9 tests: mint, sign-in, drop) | 42 | 3% |
| `context` and `page` | 33 | 2% |
| Worker starts | 1 for 104 tests | |

Two suspects are cleared. Every `test.use` in the visual specs sets test-scoped options
(`colorScheme`, `viewport`, `locale`, the step bounds, `privateShopSlug`), and Playwright keys a
worker only on worker-scoped fixtures, so the whole shard runs in one worker and one browser.
`privateShop` costs 3%. The largest cost outside the captures is the per-test reset.

On CI, the "7.1 minutes recorded" per shard counted only the 622 of 836 captures that
`scripts/e2e-durations.json` had durations for. The deal weighs each unrecorded capture at the
recorded mean, which puts the shard at about 9.5 minutes. The rest of the 12.3-minute job is
about 50 s of job steps and the run's own setup.

To measure again, run `pnpm e2e:build`, deal a shard with `node scripts/e2e-shard.mjs`, then
run `E2E_WORKERS=1 VISUAL_TIMING_OUT=.agent-out/timing.json pnpm exec playwright test e2e/visual --test-list <list> --reporter=line,./e2e/visual-timing-reporter.ts`.

**CI uses two workers per visual shard under option B.** A worker-count trial workflow and its
byte-comparison script were deleted; unexplained visual differences remain unapproved.

Byte equality is stricter than reg-suit would be, which ignores anti-aliasing (`enableAntialias` in
`regconfig.json`) and up to 20 stray pixels (`thresholdPixel`, ADR 20260729-reg-suit-visual-regression). Two one-worker runs of shard 1 on 2026-10-24 differed in three of 201 PNGs. Two
were a timed toast caught at one width and gone at the next, now waited out before the capture
(`blowout-cascade`, `staffing-shift-remove-disclosure`). The third was anti-aliasing on one map
pin (`dive-sites-library-pin-selected`, a channel difference of at most 3). So a difference in a
trial is a worker-count effect only when one-worker runs agree on that capture.

## Commands

```bash
pnpm test          # unit + component, once
pnpm test:watch    # during development
pnpm e2e           # Playwright (auto-detects sandbox Chromium; CI installs its own)
pnpm visual        # capture screenshots and run reg-suit comparison and publish to S3
pnpm check         # repo safeguards + lint + typecheck + unit — the pre-commit bar
pnpm simulate:day  # one whole dive day against the built server, clock advancing (nightly)
pnpm persona:bots  # the fifteen personas walked against the demo shop (weekly; --dry-run files nothing)
```

### The one-day simulation

`pnpm simulate:day` is V-04's rehearsal run by a machine: a fresh shop is minted, its clock set to
six in the morning, and the day is driven as its people would drive it — a diver books a seat on
the public page, signs the waiver from their link and files their certification card from it, the
counter sights the card, verifies it and checks them in, the crew say
*Boarding*, run roll call before departure, tap *Underway*, count heads after every dive, say
*Heading in* and *Home*, the shop closes the day, the recap pass runs after its four-hour floor,
and the diver reads the recap. Between states the frozen clock is moved forward through
`POST /api/test/clock`, so every stamp lands at the hour it would on a real day.

It is the e2e fleet's own machinery under a config of its own, not a second harness:
`scripts/simulate-day/playwright.config.ts` starts one of the fleet's worker servers with the
fleet's environment (`e2eServerEnv`, exported from `playwright.config.ts`) at the top of this
checkout's port block, and `scripts/simulate-day/day.spec.ts` drives it with `e2e/helpers.ts` and
`e2e/fixtures.ts`'s `makeActivitySafe`. The states are `DAY_STATES` in
`scripts/simulate-day/lib.mjs` (their timing and the transcript are the pure, unit-tested half),
one serial `test` each, so the first state the day cannot reach fails by name and stops the run.

The spec lives under `scripts/simulate-day/` rather than `e2e/` because the fleet discovers every
spec in that tree and CI deals them into shards, and this one takes minutes, owns its clock and
belongs to a nightly job. The clock route is likewise for this runner alone: a fleet worker's clock
is shared by every spec it runs (`seed-evening` moves the whole day's departures instead, and
`depart-trip` moves the one a spec names), so no `e2e/` spec may call it.

What it leaves behind (`simulation/`, gitignored): a full-page screenshot per state, and `day.md`
listing each state with the shop-clock time it was reached, how long it really took, and its
screenshot — with a failed state named and everything after it marked *not attempted*.
`.github/workflows/simulate-day.yml` runs it every night (and on `workflow_dispatch`), builds
once, and uploads `simulation/` whether or not the day completed. The same job then rehearses the
one-trip trial, a shop that keeps its booking tool and runs one trip in DiveDay: it runs
`e2e/paste-list.spec.ts` and `e2e/sold-elsewhere.spec.ts` (paste a list onto an unpriced trip, read
what went out to each person, land on who is ready) against that build with `pnpm e2e:run`. They
are fleet specs, so every pull request runs them too; the nightly run catches what other merges
break between pull requests, and either step failing turns the night red. Options: `--no-build` (reuse
the build on disk, as the workflow does), `--keep`, `--out <dir>`, `--start <iso>`.

### The weekly persona walk

`pnpm persona:bots` re-reads [the persona frame](../product/personas.md) with a machine (N-61). It
opens every surface the fifteen personas name, against the demo shop, as the persona who lives on
it — anonymously for the diver-facing pages, signed in as that persona's role for the staff ones,
and in Spanish for Ingrid, whose findings are invisible in English — runs a fixed set of probes on
each, photographs the surfaces the findings name, and files what it found as `needs-triage` issues.

**Every probe is deterministic.** Each one answers yes or no from the rendered DOM, the response
status: a missing skip link, a message key that reached the screen instead of a sentence, a page
that did not render, a browser console error, a `/s/**` page that does not name its shop, an image
with neither dimensions nor lazy loading. The persona doc's softer lines stay a human's reading — a
bot guessing at those would file opinions into a tracker one person reads.

**It may file three issues a week, and stops filing at forty.** The volume policy is
`scripts/persona-bots/findings.mjs`, unit-tested in `findings.test.mjs`: one issue per finding
*class* however many surfaces it fires on, a comment rather than a second issue when the class is
already open, never a re-file once a human has closed it, three new issues per run, and nothing at
all once the `needs-triage` inbox is at forty. Every rendered body is put through
`findIssueProblems` — the same function `pnpm check:follow-ups` runs over the live tracker every
day — before anything is filed, because one malformed issue fails that scan for everyone. ADR
[20260907-persona-bots-file-under-a-ceiling](../architecture/decisions/20260907-persona-bots-file-under-a-ceiling.md)
carries the reasoning and the numbers.

**Forty means forty *awaiting triage*.** An issue also carrying `parked` or `waiting-on-external`
has been read and deliberately deferred, and does not count against the brake — parking is an act of
triage, and triage is what the ceiling exists to reward, so ten parked findings must not silence the
walk forever (#1497). Those issues are still deduplicated against: a class whose issue is parked gets
the ordinary comment, never a second issue. The run summary states both numbers on every run, braked
or not, so the difference between the two is visible rather than inferred. The ceiling itself did not
move; forty is changed by deciding it is wrong.

**An opt-in second pass judges rather than measures** (#1498). `pnpm persona:bots --judge` — off by
default, and reachable in CI only from `workflow_dispatch`, never from the Monday cron — reads the
screenshots the walk already took back against two personas' own sections of
[personas.md](../product/personas.md): Nadia's and Kai's, whose "hold the line on" lists are almost
entirely about words on a screen. `scripts/persona-bots/judge.mjs` builds the prompt, drops any
finding that names a surface the persona was not shown or quotes nothing off the screen, and
fingerprints on the persona, the stop, and a *normalised* claim, so two runs that say the same thing
in different words collide and a closed judged issue is never re-filed. Judged findings sit in the
last severity band, below every mechanical one, so they can only ever spend issue budget the
measurements did not. Every other rule — the brake, the comment ceiling, the suppression, the
`findIssueProblems` self-check — applies to them unchanged. With the flag off nothing here runs and
the walk takes exactly the screenshots it always did. ADR
[20260907-persona-bots-file-under-a-ceiling](../architecture/decisions/20260907-persona-bots-file-under-a-ceiling.md)'s
"The judged pass" section carries the reasoning.

Like the one-day simulation it is the e2e fleet's own machinery under a config of its own:
`scripts/persona-bots/playwright.config.ts` starts a worker server on this checkout's port block,
`walk.spec.mts` drives it, and the screenshots come from `scripts/screenshot.mjs` rather than a
capture driver written for the occasion. **Nothing in it is a gate**, in either direction: a
finding is data written to `persona-bots/findings.json` and never a red test, and every way the run
can break — no browser, no build, an incomplete walk, an unreachable `gh` — prints `DID NOT RUN` or
`DID NOT FILE` with the reason and exits 0.

`.github/workflows/persona-bots.yml` runs it at 07:00 UTC on Mondays (and on `workflow_dispatch`,
which offers a dry run), builds once, and uploads `persona-bots/` whether or not the walk finished.
Options: `--dry-run` (shape the issues and print them, file nothing — what a session runs),
`--judge` (the opt-in judged pass; needs `ANTHROPIC_API_KEY`, and prints `DID NOT JUDGE` and carries
on without it), `--no-build`, `--keep`, `--out <dir>`.

### Unit CI deadlines and isolation

The unit fleet uses six cost-weighted shards, each keeping the 15-minute job deadline and the
existing per-file isolation. Every selected test still runs once; the safety coverage job merges
all six blob reports against the coverage rules. This adds parallel capacity; it does
not establish a speedup until the final commit's complete fleet and coverage merge pass.

Issue #4374's investigation found the committed calibrated profile catalog empty. Calibration
landed on November 9 after that Monday's 05:00 UTC refresh slot, and the suite-overlap fix landed
on November 11; the next scheduled refresh is November 16. Refresh only adopts a profile after three compatible complete successful histories and held-out validation;
it must not substitute a cancelled shard's partial map. The weekly refresh recognizes a complete
fleet by that historical run's job names, so older four-shard and current six-shard runs are both
eligible. The legacy map remains the fallback until compatible calibration is available.

The #4421 final-head run's latest successful unit jobs took 629.04, 748.32, 845.32 and 840.05 seconds
in Vitest on Ubuntu 24.04 with V8 coverage. Test bodies were 64–66% and imports 26–27%; setup,
transform and worker startup made up the remainder. Those timings include a second attempt of
shard 3, so they describe the latest successful fleet, not a controlled before/after trial.
Aaron approved building the database-worker trial (#4416) on 2026-11-12. Its three shuffled CI
trials and paired baseline evidence remain required; a mock-free file can still hold module-level
state. The acceptance and revert criteria are recorded below.

### Coverage floors

`vitest.config.ts` measures coverage only with `--coverage.enabled`, and only on the safety
files: every non-test `src/lib` and `src/db` file the `dive-domain-expert` patterns in
`scripts/check-pr-body.mjs` match (minus seed and copy files), plus `trips`, `authz`, `checkouts`,
`refunds`, `promo-caps` and `account-security` (`scripts/coverage-safety-files.mjs`). CI's six unit shards run with
`--coverage.enabled --reporter=blob`; the `coverage-floors` job merges the blobs (`vitest run
--merge-reports --coverage.enabled`, no second test run) and runs `node scripts/coverage-floors.mjs`.
It fails when a safety file has one branch no test takes ([the check](../agents/repo-checks/coverage-floors.md)).
No number is stored and no tag excuses a branch. On a pull request that changed none of the safety files, their tests or the shared
harness (`scripts/coverage-relevant.mjs`, the `changes` job's `safety` output) the shards run without
coverage and the job is skipped; a push to main always runs both. The merged
report is the `coverage-report` artifact. Locally: `pnpm coverage:floors` (a full unit run). ADR
[20261015-coverage-and-mutation-testing](../architecture/decisions/20261015-coverage-and-mutation-testing.md).

### Breakage drills

Coverage says a line ran; a breakage drill asks whether a test would notice if it were wrong. On
every pull request that changes a money or safety file (`scripts/mutation/scope.mjs`: the coverage
safety files plus payments, billing, refunds, checkouts, trip credit, promo codes, discounts, fees,
deposits and payouts), ci.yml's `mutation-diff` job runs `pnpm mutate --diff <base>`: it breaks
each changed line a few small ways (flip a comparison, swap and/or, drop a condition, skip a call,
change a number, negate a check, return nothing) and reruns the tests that import the file for
each break. A line counts as changed only when its text did: a line the branch removed
elsewhere word for word was moved, not changed, and a renamed file is diffed against its old path
(`git diff -M`, the old path included even when it was outside the scope), so moving a file into
`src/features` breaks only the lines the move also edited. A hub that more than 40 test files import (`src/db/bookings/bookings/`) is run against the
tests named after it, since hundreds of database files per break cannot finish. A break no test notices is a survivor, printed as `path:line  <what>: <was> -> <became>  | <line>`.
While `scripts/mutation/policy.json` sets the file's class to `"block"`, a survivor fails the job.

The fix for a survivor is a test that fails when that line is wrong. When a break cannot change
behavior, write the line so the break is impossible: type the value so it cannot be missing, or delete
the guard nothing reaches. No comment excuses a line. Logging calls, types, imports, SQL templates and object keys are never broken.

Each break runs as its own Vitest process with the broken text handed to Vite by
`scripts/mutation/vite-plugin.mjs` (`vitest.mutation.config.ts`), so no file on disk changes.
Before any break, each selected test file runs once unbroken, however many changed files select it, a few files to a run; a red baseline stops the drills.
A break gets twice the time its tests took unbroken (at least 30 seconds, or 90 with a database), so slow
tests cannot pass for a catch. The unbroken runs
take at most half the time, files with the fewest tests first, and a file not reached is not
broken. A run tries at most 150 breaks in 20 minutes; past either, `.agent-out/mutation-diff.json` says `capped` or
`timeBoxed` and how many were not tried. The weekly `mutation.yml` breaks every line of each file in
`scripts/mutation/weekly-files.json` and fails a file with any survivor, or with a break it did not get
to try. While that run is red on main, ci.yml's `mutation-main` drills each red file whole on every
pull request that changes code, and a file that still fails blocks the merge. A push to main drills
the red files again, so a merged fix clears it without waiting for Sunday. ADR [20261122-diff-mutation-testing](../architecture/decisions/20261122-diff-mutation-testing.md).

### Why `playwright-core` is pinned in devDependencies

`playwright-core` is declared explicitly at the exact version `@playwright/test` resolves to. It is
not a dependency anything imports directly. It was added to decide which copy `@axe-core/playwright`
bound its `playwright-core` **peer** to: without it, two copies sat in the tree (`@playwright/test`'s
and the exact alpha `@playwright/mcp` pins), and `AxeBuilder` wanted a `Page` from the other copy, a
hard `tsc` error that turned `main` red after a routine bump. The axe package went on 2026-10-24;
the pin stays so the tree keeps one browser driver.

Keep the pin equal to `@playwright/test`'s version when either moves. One browser driver in the
tree is also what ADR 20260730-pinned-browser-visual-determinism assumes.

## The route coverage ledger

`pnpm check:repo route-coverage` (part of `pnpm check:repo`) checks static source associations for every
`src/app/**/page.tsx` route: an `e2e/*.spec.ts` file and an `e2e/visual-*.spec.ts` capture, or a written
`exempt` reason for the half it lacks. A spec's path literal associates it with a route; a capture
uses the last such literal within its test. These associations are candidates for coverage, not
proof that a route was visited or a capture ran. A capture never counts as a route's flow spec.

The ledger's `a11y` column has been empty since the suite's scans were removed (2026-10-24,
[above](#what-each-layer-is-for)). `scripts/route-coverage.json` retains explicit click-reached
associations and written exemptions for what source inference cannot resolve.

It exists because a page with no test is silent by construction: it produces no failure for anyone
to notice. A 2026-08-03 evaluation of the test system found three staff pages that had shipped with
neither an e2e spec nor a visual capture — the new-order page (now the Orders add panel),
`/shop/[shopSlug]/dive-sites/catalog`, and `/shop/[shopSlug]/staffing`. All three have since been
covered. Closing an exemption means writing the missing coverage and deleting its reason in the
same change.

The hand-written half is the part no string shows. A spec sometimes reaches a route by *clicking* —
`e2e/waivers.spec.ts` gets to `/ready/[token]/waiver` by pressing "Send waiver" and following the
link the request carried — and guessing those would invent coverage, so they are named by hand. A path literal
that associates a spec with a route needs no edit: the ledger used to list every route's specs by
hand, and it was the file every feature layer of a stack conflicted on.

```bash
node scripts/check-route-coverage.mjs            # the gate
node scripts/check-route-coverage.mjs --report   # per-route table, derived and hand-written: ok / GAP / EXEMPT
node scripts/check-route-coverage.mjs --write    # prune the file back to its exceptions
```

`--write` is a ratchet, like `scripts/check-copy.mjs`. It drops an entry for a deleted route, drops
hand-written names from a column the tree now covers for that route, and banks a closed gap by
removing an exemption the route has outgrown. It never writes an entry for a new route and never
adds an exemption — an uncovered route stays red until someone writes a test or types a reason — and
if a hand-named spec or capture has vanished it refuses and says so; `--absorb` is the loud escape
hatch for the one honest case, a merge from a branch that deleted it.

## The test database is a snapshot, not a boot

Database-backed tests call `seededTestDb()` / `seededShopContext()` from `@/test/db`. They still
get a fully isolated in-memory PGlite database per test — but it is hydrated from a template
snapshot (migrated + demo-seeded, built once per run by `src/test/global-setup.ts` and cached in
`node_modules/.cache/diveday/`), not by replaying migrations per test. Replaying was ~3s per test;
hydrating is a few hundred milliseconds. Two rules keep this sound:

- Never cache or share a database across tests; call the helper per test.
- Don't call `createTestDb()` + `seedDemo()` directly in tests — that's the slow path the helper
  exists to avoid. (`createTestDb()` alone is fine for the rare test that wants an *unseeded* db.)

The snapshot input manifest lives in `src/test/db-template-inputs.ts`: migrations, non-test source,
configuration, package metadata and the lockfile. Test/spec files and snapshots are excluded identically in both cache layers. Including the remaining
source graph deliberately
invalidates on some unrelated edits, rather than missing a transitive seed helper. CI uses the
same manifest. Each of the three variants (lean, history, empty) is an immutable SHA-256-named
blob; one atomically renamed manifest publishes a complete generation for its input fingerprint.
Readers resolve their own checkout's fingerprint, verify size and checksum, and memoize bytes by
cache directory and content identity. A shared worktree cache cannot substitute another version.
Global setup validates every blob before calling a generation a cache hit. The frozen clock keeps
fixture dates deterministic; this is not a claim that Postgres dump bytes are byte-identical.

After stopping every test and watch invocation sharing the cache, run
`node --import tsx src/test/db-template-cleanup.ts --idle --keep=3` to retain the three most
recent generations and their shared blobs. `--idle` is an explicit assertion by the operator,
not process discovery; never run this maintenance alongside tests. The command refuses malformed
manifests and leaves unrelated files alone. There is no opportunistic deletion under readers.
CI cache retention separately bounds hosted storage.

### One database per file, when a file can take it

`seededTestDb()` hydrates per **test**. `fileScopedShopContext()` hydrates per **file** and gives
each test a transaction that is rolled back afterwards — the same isolation, arrived at differently,
and typed as `AppDb` so query code needs no change:

```ts
const ctx = fileScopedShopContext();

it("…", async () => {
  const { db, shop } = ctx;   // `db` is this test's transaction
});
```

Measured on 2026-09-02 across the three files converted so far (`trips-queries`, `readiness`,
`divers` — 132 tests): **109.3s of test time down to 12.8s**, and 48.8s of wall-clock down to 11.2s.
The 38 database-backed files under `src/db` carried 849 of 988 test-seconds in a measured CI shard,
so this is most of the unit suite's cost.

On 2026-10-10 the 76 heaviest files still hydrating per test were converted (code review
2026-10-10, finding 6). The ten heaviest, each run alone on one loaded machine before and after:
3,480s of wall-clock down to 833s — `waivers` 447s to 96s, `checkouts` 501s to 90s, `manifests`
549s to 106s, `orders` 477s to 60s, `notifications` 354s to 44s, `reporting` 337s to 57s,
`executed-dives` 252s to 80s, `courses` 221s to 91s, `stripe/route.replay` 170s to 57s, and `seed`
172s to 152s (most of `seed` is the reset and seeding it tests, on unseeded databases).

**The rollback is the whole mechanism**, so a *test* that needs a committed database, or its own
transaction semantics, takes its own `seededShopContext()` while the rest of its file shares the
file's. The exception is made per test, not per file: a file's setup helper takes
`{ fresh = false }` and returns `fresh ? await seededShopContext() : ctx`, and the one test that
needs it calls `context({ fresh: true })`, with the reason in a comment beside `ctx`. Four cases,
the last of which is the surprising one:

- **A test that opens its own transaction** gets a savepoint instead of a top-level one — and the
  outer transaction has already frozen `now()`. `src/db/boarding/manifests.offline-evidence.test.ts`'s same-transaction,
  same-timestamp tie-break tests would still pass and prove less, and so would any test that needs
  `created_at` to advance between two writes (`src/db/money/tips.test.ts`'s "most recently started"), or
  forces a `created_at` tie on purpose (`src/db/waivers/waivers-trip-status.test.ts`).
- **Concurrency races** (`Promise.all` of two calls that each write). Inside one transaction their
  nested transactions become interleaved savepoints on one connection, so the race proves nothing
  and can fail for reasons of its own.
- **A test that builds its fixture twice** and so collides with itself on a unique key
  (`src/db/people/diver-merge-preview.test.ts`).
- **A test that provokes a database error and keeps querying.** Postgres aborts the *whole*
  transaction on a failed statement (`current transaction is aborted, commands ignored until end of
  transaction block`, 25P02), so every line after an expected `.rejects.toThrow()` fails too — or
  worse, a second expected refusal passes for the wrong reason. In autocommit only the failing
  statement fails. `src/features/people/divers/store.test.ts`'s erasure test and `src/features/money/shop-subscriptions.test.ts`'s
  two "another shop holds this Stripe id" tests take their own for this reason.

`fileScopedEmptyContext()` is the empty counterpart for pure report projections that insert
literal fixture rows and only read results. It obeys the same exclusions above. The report-lines
suite uses it; seeding, money transitions, constraint failures and concurrency tests still need
fresh databases. The shared transaction opener rejects readiness immediately when BEGIN fails,
retains the original cause, and waits for rollback before another case starts.

Both take `committedBeforeTests`, which writes rows into the file's database once, before the first
test: one minted demo shop or one issued preview that every case then reads or changes inside its
own rolled-back transaction (`reap-demos-cascade.test.ts`, `demo.preview.test.ts`). A case about the
mint itself still mints its own. A file whose cases need a demo to have been entered and are not
about minting one fakes `mintDemoShop` to hand back the seeded shop
(`demo.instrumentation.test.ts`).

### When a db-backed test suddenly takes twelve times as long

`seededTestDb()` falls back to `initdb + migrate + seed` — about **8.5 seconds per test**, against a
hydration's ~0.7s — whenever there is no usable snapshot. Nothing fails; the run just gets twelve
times slower, and the first thing anyone sees is a test tripping the 20-second `testTimeout` on a
suite that was fine yesterday. **It now says so**, once per worker per variant, naming both causes:

- **Global setup did not run** — a foreign Vitest config, or a runner invoked directly. The
  documented case.
- **The snapshot is missing or corrupt.** Size and SHA-256 checks reject missing, truncated or
  altered bytes before PGlite sees them. An interrupted build cannot publish an incomplete
  generation; a complete prior generation stays readable.

Vitest defaults to the `node` environment. A test that exercises browser APIs (DOM rendering,
IndexedDB, `navigator`) opts in with a `// @vitest-environment jsdom` docblock on line 1.

## The real-Postgres suites

PGlite is the right default for everything above, but it is **single-connection**, and it is not the
engine production runs. Two claims are therefore unprovable on it, and both were live gaps:

- **The migrations had never met a real server before the production deploy did.** PGlite satisfies
  `CREATE EXTENSION pg_trgm` ([ADR 20260724](../architecture/decisions/20260724-trigram-search-indexes.md)) out-of-band, with a wasm extension loaded in JavaScript before any
  migration runs — so `drizzle/` could contain Postgres-invalid SQL and the whole suite stays green.
- **No `FOR UPDATE` in `src/db/` had ever been contended.** Two transactions cannot sit in the same
  critical section on one connection, so the oversell guard in `createBookingRecord` and the
  serialization in `withBookingPaymentLock` could both be deleted without a single test failing.
  `src/db/money/money-replay.test.ts` states the same limitation from the money side.

The `src/db/*.postgres.test.ts` suites close those — all opt-in, all skipped unless a server is
named, and all picked up by that glob rather than by a list anyone has to remember to update:

| File | Proves |
| --- | --- |
| `migrations.postgres.test.ts` | `drizzle/` applies from empty, *and* on top of the previous release's schema, *and* both land on an identical schema (read from `information_schema`/`pg_constraint`, not from Drizzle's model) |
| `bookings.postgres.test.ts` | Two — and five — genuinely concurrent transactions racing for the last seat sell exactly the seats that exist |
| `account-security.postgres.test.ts` | Two and five competing sign-ins consume one recovery code once; different codes cannot resurrect each other; simultaneous sign-ins spend one TOTP step once |
| `integration-events.postgres.test.ts` | Two independent workers claiming one integration delivery award one claim and increment its attempt count once |
| `notifications.postgres.test.ts` | Two overlapping retry drains send one queued message once, while the provider remains suspended until the losing drain returns; final counters and payload cleanup agree |
| `payments.postgres.test.ts` | Two simultaneous payment writes leave one unbroken `booking_payment_events` chain rather than a fork |
| `refunds.postgres.test.ts` | Two — and five — simultaneous taps of Refund on one paid order reach Stripe exactly once; the losers are refused locally with `in_progress` rather than by Stripe's over-refund rejection (PAY-L3) |
| `roll-call.postgres.test.ts` | The counter marking a diver not here and the crew boarding them at the rail serialise on the booking row, so a standing `boarded` result and a released seat never both stand — the rail overrules the desk, and never refuses |
| `seat-lock-order.postgres.test.ts` | Seat writers meeting on one departure (an undo of a no-show, a counter check-in, a participant-type change, the rail boarding) take the trip and then the booking, so none of the pairs deadlocks (#2324) |
| `seat-locks.postgres.test.ts` | `lockSeat` parks a second counter action on the departure before it holds the seat, leaves a roll-call insert's `KEY SHARE` alone, and gives up a wait on a stuck departure in five seconds (`55P03`, `boundLockWaits`) |
| `work-orders.postgres.test.ts`, `waivers-templates.postgres.test.ts` | Two simultaneous tickets, or two saves of a release, get consecutive numbers; and neither waits behind an insert elsewhere in the shop, because the shop row is locked `for no key update` |
| `course-forms.postgres.test.ts` | Two course syncs in one shop, each holding its course insert's `KEY SHARE`, both finish with one form per title; with the shop locked `for update` Postgres kills one with `40P01` |
| `account-tokens.postgres.test.ts` | Two simultaneous taps spend one reset or invite link once; two reset requests leave one live link; a staff removal meeting a reset or verify spend on one account takes the account lock first on both sides, so neither dies with `40P01` (#4068) |
| `promo-caps.postgres.test.ts` | The last use of a capped code goes to exactly one of two checkouts |
| `waitlist.postgres.test.ts` | One diver joining a full departure's wait list twice at once leaves one person and one entry |
| `tips.postgres.test.ts` | One booking tipping twice at once asks Stripe for one session |
| `src/features/crew-and-boats/calendar-sync/feed-leaving.postgres.test.ts` | A calendar feed issued while its holder is removed or demoted: either order leaves no live feed the holder no longer earns, because all three take the staffer's `people` row lock (#3996, #4012) |
| `postgres-harness.postgres.test.ts` | The harness itself: finishing a test never terminates a connection that is still alive, and an unreleased `holdRowLock` gate does not hang teardown |

| `src/db/bookings/seat-races.postgres.test.ts`, `src/db/boarding/offline-sync-races.postgres.test.ts` | Each seat sale, and each roll-call tap, stopped before every statement it sends while another runs ("Every order", below) |

A new suite needs no wiring beyond the name: write `src/db/<thing>.postgres.test.ts` against
`@/test/postgres` and CI runs it. Do not add one outside that glob — it would skip in the unit shards
for want of `DIVEDAY_TEST_POSTGRES_URL` and never run anywhere else.

### Every order, not one race

A race test picks one meeting of two transactions. `interruptAtEveryStatement`
(`src/test/interrupt-walk.ts`) takes them all in turn: it runs the real operation against a fresh
world, stops it before its first statement, runs another operation to its end (or until Postgres says
it waits on a lock), lets the first go on, and asks whether the promise held. Then it stops before the
second statement, and so on to the commit. `seat-races.postgres.test.ts` does that for every pair of
seat operations, and `offline-sync-races.postgres.test.ts` for a phone's saved roll call meeting live
taps, a seat move and a removal. `src/db/boarding/offline-sync.model.test.ts` walks the slower orders
on PGlite: live taps, a page left open, a copy saved again, two phone taps sent and resent in any
order, five steps deep.

Two at a time still leaves the orders three make. `pnpm formal` covers those in a model:
`formal/seat-sales/SeatSales.tla` writes each statement of each seat operation as one step, and TLC
(the TLA+ model checker, pinned by hash in `scripts/formal.mjs`) visits every state. It then turns off
each rule the code relies on, such as the boat's row lock, and fails unless the promise that rule
protects breaks. The model is a drawing of the code, so it is only as true as its last reading: the
**verify-seat-races** skill holds the map from step to function and shows what changed since the last reading.

The model found three faults, each then reproduced by the walk above and fixed: an undo that had read
the old boat could seat a diver on a boat that had since filled; two taps on Undo could both answer
"restored"; and a removal could ask who was aboard the boat the diver had just been moved off.

### Reading a race test correctly

These use `holdRowLock` + `waitForLockWaiters` from `src/test/postgres.ts`. A third connection takes
the contested row's lock first; the contenders are started and the test waits until Postgres itself
reports them all parked on it before the gate is released. Without that, "fire two promises and
assert one won" passes for a sequential run exactly as it does for a contended one.

**The gate establishes simultaneity; it does not detect the guard.** This is worth stating plainly
because the intuitive reading is wrong: a contender blocks on the gate whether or not the code under
test locks anything, because its `INSERT` takes a `KEY SHARE` lock on the referenced row during the
foreign-key check, and that already conflicts with the gate's `FOR UPDATE`. What catches a missing
guard is always the **outcome** assertion — the seat count, the event chain.

That is measured, not assumed. Deleting the `.for("update")` in `createBookingRecord` and rerunning:
`waitForLockWaiters` still passes, and the one-seat trip sells **2** seats while the two-seat trip
sells **5**. Deleting it in `withBookingPaymentLock`: both payment events come back claiming no
predecessor — a forked trail. Anyone tempted to simplify these tests should re-run that experiment
first.

For the same reason, **never order a race test's rows by a column that does not order the writes**.
`booking_payment_events.id` is `defaultRandom()`, `occurred_at` comes from the frozen clock and is
identical across contenders, and `created_at`'s `now()` is transaction-*start* time — the same
instant for two contenders released from one gate. An earlier draft of the payments test sorted by
`id` and passed about half the time. Assert the invariant (follow `previous_status` to rebuild the
chain), not an incidental storage order.

**A fake that returns instantly is not a stand-in for a network round trip, and the difference is a
flake.** `refunds.postgres.test.ts` asserts the losing taps are refused with `in_progress` while the
winner is away at Stripe. In production that call takes hundreds of milliseconds and the losers
certainly answer inside it; against a fake provider that resolved on the next microtask the winner
came straight back, asked for the order row again to write `status = 'refunded'`, and could be
granted that lock ahead of losers still queued — which then read a refunded order and answered
`not_paid`. Correct behaviour, different refusal, red test:
`in_progress, not_paid, not_paid, not_paid, refunded` turned up once in fifteen full-suite runs. The
fix is `tapsMeetingAtStripe`, which holds the winner inside the provider until every other tap has
answered, so the scenario the test describes is the scenario it runs. It counts a tap that *reaches*
the provider as having arrived, not only one that answered — otherwise deleting the guard (all five
claim, all five reach Stripe, none can answer) would deadlock and report a timeout instead of the
five idempotency keys that are the real evidence.

### The teardown may not drop a database out from under a live connection

`await pool.end()` does **not** mean the server-side connections are gone. pg-pool's shutdown removes
each idle client from its own bookkeeping synchronously and then calls the asynchronous
`client.end()` without waiting for it, so the promise resolves once a Terminate message has been
*queued* — measured on pg-pool 3.14.0, seven pools opened, queried and ended together left a live
backend behind in **153 of 200** iterations.

The teardown in `src/test/postgres.ts` used to follow that straight into
`DROP DATABASE … WITH (FORCE)`, which terminates whatever is still attached — so it was racing the
graceful disconnects it had itself just started. When the drop won, the surviving client took
`FATAL 57P01 terminating connection due to administrator command` with no query in flight, pg
re-emitted it as an unhandled `'error'` event on its pool, and the job died reporting
`Tests 9 passed (9)` and `Errors 1 error` in the same summary (observed on f476e58). Every assertion
in the suites had already passed; nothing they check could have caught it.

Teardown now waits for `pg_stat_activity` to report the scratch database empty and then drops it
without `FORCE`, so there is nothing left to terminate. `FORCE` survives only on the path where the
wait times out — a connection that never drained is a real leak, so that path drops the database
anyway (no orphans on the server) and then **fails the test** naming it. Two rules follow for anyone
touching the harness:

- **Every pool it creates gets an `error` listener.** A `pg.Pool` without one turns any death of an
  idle client into an uncaught exception that kills the worker; the harness collects them instead and
  reports them against the test that caused them. Collected, never swallowed.
- **A `holdRowLock` gate is released even if the test never releases it.** Its transaction otherwise
  never commits, its client never returns to the pool, and `pool.end()` — which *does* wait for
  checked-out clients — waits forever, so an ordinary assertion failure is reported as a teardown
  timeout. The safety release is an `onTestFinished` registered inside `holdRowLock`; Vitest runs
  those in reverse registration order, so it always runs before the teardown that closes its pool.

`postgres-harness.postgres.test.ts` holds both to account, and does it by arranging the race rather
than waiting for it: a race that fires on a small fraction of runs proves nothing when it does not
fire.

### Running the real-Postgres suites locally

One environment variable is the whole switch. It is deliberately **not** `DATABASE_URL` — that is
what `getDb()` reads, and `vitest.config.ts` and `src/test/global-setup.ts` both pin it to `""` so no
test can reach a real database by accident. Reusing it would point every unrelated test in the run at
the server.

```bash
docker run --rm -d --name diveday-pg -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16

DIVEDAY_TEST_POSTGRES_URL=postgres://postgres:postgres@localhost:5432/postgres \
  pnpm exec vitest run --reporter=dot src/db/*.postgres.test.ts
```

Any Postgres 16 reachable by URL works — a local `initdb`/`pg_ctl` cluster is fine, and the account
needs `CREATEDB` because each test creates and drops its own scratch database. Run it against a
server holding anything you care about and it will happily create databases there; point it at a
throwaway.

With the variable unset, `describePostgres` registers a skipped suite: no connection attempted, no
service required, `pnpm check` and CI's six unit shards completely unaffected. If these ever *fail*
rather than skip on a plain `pnpm test`, that is a bug in the harness, not a missing server.

The second migration test needs real git history (it reconstructs the previous release's `drizzle/`
tree via `scripts/previous-release-migrations.mjs`) and **throws rather than skips** when it cannot
resolve a base commit — deliberately, so a too-shallow clone cannot quietly turn it into a test that
proves nothing. On a shallow local clone, `git fetch --unshallow`.

### In CI

The `real-postgres` job in `.github/workflows/ci.yml` runs them all against a `postgres:16` service
container. It is gated two ways: on any PR touching `src/db/**`, `drizzle/**`, or the harness, and on
a nightly `schedule:` regardless of the diff — because what invalidates the proof usually arrives
from another branch. Every pre-existing job in that workflow carries
`if: github.event_name != 'schedule'` so the nightly runs this job and nothing else; those guards are
load-bearing. What the job does *not* prove — anything involving production data volumes — is in
[deploy-and-migrations-runbook.md](deploy-and-migrations-runbook.md#what-ci-rehearses-and-what-it-still-doesnt).

`vitest.config.ts` uses `pool: "forks"` to keep PGlite WASM out of the shared V8 page-table
failure seen with worker threads. Isolated projects retain a separate module registry per file;
`dbShared`, `lib` and `guards` explicitly share registries within their workers.

Database test files with no directly detected process-wide state (no `vi.` call, no `process.env`, no
`globalThis`) run in the `dbShared` project, which shares a fork and its module cache between files
(`isolate: false`); each test still gets its own PGlite. `src/test/projects.ts` selects the files,
so a file that later adds a mock or a stub moves back to `db` by itself. The 174 qualifying files
moved into `src/features/` share on the same terms since 2026-12-23. Locally the 669 files ran
in 196 s shuffled against 403 s isolated, all passing (issue #4416). A one-week trial from
2026-11-12. Revert the shared project on **any** shared-only or order-dependent failure, as the
original issue requires; neither a repeated failure nor multiple failing files are prerequisites.
Aaron's approval to build #4416 does not approve the weaker threshold previously written here.
The source scan cannot prove freedom from mutable imported singletons.

The local numbers above are exploratory evidence, not acceptance. PR #4425's final-head CI
43161708330 skipped the unit suite. Acceptance remains pending until three shuffled full CI
trials have complete comparable isolated/shared shard timings and a passing coverage check.
`vitest.db-isolated.config.ts` provides a same-commit baseline changing only `dbShared.isolate`.
The `Database shared-worker trial` workflow runs three paired seeds over all six unit shards,
with coverage enabled in both modes and unchanged test/hook/job deadlines. It runs only when
explicitly dispatched or when the `db-shared-trial` label is added to a PR, after coordinating
the runner window with the active stack owner. Preserve the artifacts and publish each shard's
elapsed time, all-file/test counts and the slowest-shard comparison in the PR. A missing,
failed, cancelled or mismatched fleet is inconclusive, never a speedup. Keep #4416 open until
the acceptance evidence is reviewed and the trial lands (or is reverted for failure/no gain).

Trial run 51464500851 (2026-12-23, PR #5568, three seeds) is inconclusive by that rule: 11 of 36 jobs
failed, all on `queue-roll-call.test.ts` and `cross-shop.sweep.test.ts`, which were already red on
main. No file failed only when shared. Runner minutes per seed, isolated against shared: 63.9/48.2,
61.9/45.9 and 63.4/44.5; slowest shard 13.0/9.8, 12.6/9.2 and 12.6/8.6 minutes. Acceptance needs a
rerun on a green base.

## Conventions

- **A unit test reads copy by key too.** Under `src/app`, `src/components` and `src/features`, a
  Testing Library query for words that one en-US bundle key holds is refused by
  `pnpm check:repo unit-words`, which prints the key. Words the file also passes in (a prop, a
  fixture) are the test's own data, and keys no screen reads and sample values are not copy; a test
  about the wording tags the line `unit-words-ok: <why>`. The safety sentences themselves are held in
  `src/i18n/safety-words.test.ts`. `src/app/(token)` is not covered yet.
- **A spec never quotes a sentence.** A locator or text-assertion literal that one en-US
  bundle key holds is refused by `pnpm check:repo e2e-hygiene`, which prints the key. Find the element
  by role and name, reading the words from their bundle by key (`diverTranslator("en-US")`,
  `staffTranslator("en-US")`; `.claude/rules/e2e.md` shows both). Seed data (a shop's tagline, a
  diver's review) is not copy: import its constant from the seed, or quote fewer words.
- **Prefer `getByRole`/`getByLabel` over `getByText` in Playwright specs**, but don't hand-roll the
  visibility filter — `e2e/fixtures.ts`'s `page` fixture patches `getByText`, `getByRole`,
  `getByLabel`, and `getByPlaceholder` to `.filter({ visible: true })` automatically, so a
  React `<Activity mode="hidden">` boundary (`cacheComponents`, on since
  [ADR 20260801-cache-components-e2e-activity-migration](../architecture/decisions/20260801-cache-components-e2e-activity-migration.md))
  can't strict-mode-fail a `page.<query>(...)` call against a hidden previous route. A raw
  `.locator()` used as a final matcher, or a second actor's page opened via
  `browser.newContext()`/`context.newPage()` (wrap it with `makeActivitySafe(...)`, also exported
  from `./fixtures`), aren't covered by the fixture and need the filter or wrapper at the call
  site. See the **e2e-and-visual** skill for the full pattern and its exceptions (elements with no
  layout box, intentional hidden-element assertions).
- **Time and zone are explicit.** Any date/time test passes an explicit `timeZone`; never depend
  on the runner's locale or clock. Fixed dates, not `new Date()`.
- **E2E keeps real application boundaries and disables third-party HTTP.** Exercise Next, auth,
  and the isolated PGlite database together. Test provider adapters with injected fakes in Vitest;
  do not add browser-level service-worker mocks for server-side providers.
- **E2E staff tests reuse a per-worker session.** Each worker signs in through the real form
  once (`ownerStorageState` in `e2e/fixtures.ts`) and staff specs opt in with
  `signedInAsOwner()` at file or describe scope instead of walking the sign-in form per test.
  `auth.spec.ts` — and the mid-flow sign-out/sign-in legs of the booking loop — still exercise
  the live form; tests that must start signed out simply don't opt in.
- **E2E runs parallel against a precompiled server fleet.** `pnpm e2e` builds once (`next build`)
  and Playwright starts one `next start` server per worker, each with its own in-memory PGlite
  database (`e2e/servers.ts`, `playwright.config.ts`), each supervised as a process group
  ([ADR 20260816](../architecture/decisions/20260816-e2e-server-process-groups.md)). Precompiled routes avoid the dev-mode
  first-hit compile; the isolated per-worker databases let specs run `fullyParallel`. Every spec
  imports `test`/`expect` from `e2e/fixtures.ts`, not `@playwright/test` directly — the fixtures
  point each worker at its own server and reset the demo shop's schedule (`POST /api/test/reset`)
  before each test. A reset runs the delete half and replays a copy of what a real
  `resetDemoSchedule` wrote (`src/features/demo/demo-reset-snapshot.ts`, ADR
  20261024-e2e-reset-replays-a-snapshot). `pnpm e2e:build` takes that copy once, with the migrated
  and seeded database, into `.next/e2e-db/` (`scripts/e2e-db-snapshot.ts`), and each server starts
  from it; a server with no snapshot, or at another `DIVEDAY_CLOCK`, migrates, seeds and takes its
  own copy on its first reset; the demos earlier tests minted are deleted the same way,
  foreign-key checks settled by set (ADR 20261120-e2e-purge-settles-by-set), and says in a
  `Server-Timing` header how it was served and what it cost. Iterating on a
  single spec, `playwright test <spec>` reuses the existing build; `next start`'s production runtime
  needs `AUTH_SECRET`/`AUTH_TRUST_HOST` and the `DIVEDAY_E2E` reset opt-in, which the config supplies.
- **The reset restores the shop's schedule, not its settings — and a spec that writes settings takes
  a shop of its own.** `resetDemoSchedule` puts back trips, bookings, waivers, roll call, the roster,
  the catalog and the promo codes, so a spec that cancels a departure or fills a boat leaves nothing
  behind. It deliberately does not put back the shop's configuration: four shop-scoped tables
  (`shop_backup_destinations`, `shop_backup_deliveries`, `shop_whatsapp_accounts`,
  `media_deletion_attempts`), every `shops` column but three, and the shifts and calendar feeds of
  the permanent staff. The list is `RESET_KEEPS` in `src/db/people/delete-path-coverage.test.ts`, and it
  fails when a new shop-scoped table joins it without a written reason. A test writing any of those
  asks for the `privateShop` fixture (`e2e/fixtures.ts`), which mints a whole seeded shop for that
  one test and signs in as its owner; the next test's reset purges it. See ADR
  20260815-per-test-private-shops for why this is per test rather than per file, and why a
  `finally` that restores the setting is not the answer.
- **Every `/api/test/*` route is guarded, and that is enforced.** The harness's own endpoints
  (`reset`, `clock`, the `shop` door and a few reads) reset and seed state and mint real tokens — the
  door's `accountToken` fact hands back a valid password-reset or invite token for any account by
  email — so every handler is `export const POST = defineTestRoute(async (request) => …)`
  (`src/features/platform/e2e-test-routes/rules.ts`), which refuses on the env predicate plus a
  `DIVEDAY_E2E_SECRET` bearer token, failing closed, before the handler runs. The `testRoute` lint
  rule refuses any other handler export there, and `seed-routes.test.ts` walks every route file,
  checks each handler is the door's, and proves each refuses before it reads a body or opens the
  database. A route that writes to a shop reaches it through `requireDemoTenant(request, findShop)`
  beside it (issue #2751; `pnpm check:repo e2e-fixtures` refuses one that does not), which refuses a
  real or missing shop with the same `testRouteRefused()` answer, `{ error: "not_available" }` and
  a 404, that the door gives.
- **Visual regression freezes the clock, never masks.** The `e2e/visual-*.spec.ts` files photograph each
  surface through `capture()` (or `capturePrint()` for the dock surfaces). Nothing is masked: the
  server clock is pinned by `DIVEDAY_CLOCK` (read through `runtimeMode()`, `src/lib/platform/runtime-mode.ts`,
  which is off whenever `DATABASE_URL` is set) and the browser clock by fixture setup, so
  clock-derived text is pixel-stable and a regression in a date stays visible. Each capture first
  waits on the heading or control it photographs, so a moved heading fails the capture as a test;
  a changed look never does: it is a reg-suit diff against the S3 baseline for the fork point.
  `pnpm visual` runs the capture and `reg-suit run`. There is no local baseline to update:
  merging is what makes a change the next baseline.

## Adding a test

Unit: create `thing.test.ts` next to `thing.ts` — Vitest picks it up. Component: same, `.tsx`,
setup already imports jest-dom matchers. Fetch boundary: same, using `msw/node`'s `setupServer` —
see `src/features/boarding/offline/store.test.ts`. E2E: add `e2e/<flow>.spec.ts`, importing `test`/`expect`
from `./fixtures` (not `@playwright/test`) so it gets the per-worker server and per-test reset; the
config builds and boots the server fleet itself. Request-level: a test in the spec that owns the route, taking
the `request` fixture instead of `page` (`e2e/seo.spec.ts`), with `maxRedirects: 0` to read a
redirect's own status and `location`.

A new e2e spec or visual capture that reaches its routes by URL is credited to them with no edit. One
that reaches a route only by clicks names itself on that route's entry in
`scripts/route-coverage.json` — the same change, not a follow-up. If it closes a gap, delete that
route's `exempt` line while you are there (`--write` does).

### Measuring fixture cost

Run `node --import tsx src/test/db-template-profile.ts .agent-out/fixture-profile.json` to measure
fingerprinting, cache lookup, any rebuilt variants, snapshot reads, and PGlite hydration on the
current machine. This explicit diagnostic writes one JSON file and closes every database it
opens. Normal tests remain quiet. It records durations, variant names and byte counts only;
no rows, credentials, or environment values. Compare repeated observations with the same input
and machine before narrowing the conservative fixture fingerprint.

Form source-policy sweeps live in `src/components/ui/form-source.test.ts`, selected by the
existing `guards` project. `form.test.tsx` holds the rendered behavior tests. The existing
`check-form-controls.mjs` guard still owns placeholder labels and action-submit rules, once in
`check:repo`. Booking diver-detail queries live in `src/db/bookings/bookings/diver-details.ts`; callers
continue importing the stable public exports from `src/db/bookings/bookings/`.

### Request-only browser fixtures

HTTP-only Playwright cases retain the automatic demo reset but do not create a browser context.
Activity recording and hydration failure detection belong to the lazy `page` fixture, so browser
cases retain those diagnostics. `e2e/fixture-api.spec.ts` refuses browser/context/page creation to
hold the request-only contract. Initial and per-test reset failures report their status immediately;
response bodies are omitted because they may include sensitive data.
