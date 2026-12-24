# Biome rules lifted from source-reading tests

Each rule below replaced a test under `src` that walked the tree reading product source as text ([source-reading-tests.md](source-reading-tests.md)). They are GritQL plugins like the rest ([biome.md](biome.md)): `scripts/lint-rules/<rule>.grit`, scoped by an `overrides` entry in `biome.json`, each with a test beside it carrying the walk's cases.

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

## settingsFragment

Refuses a string or template in production `src` (tests and `src/lib/platform/settings-fragments.ts` excluded) that spells a link to a row of Settings, such as `/settings#stripe`. `settingsFragmentHref` and `settingsFragmentPath` build it from one list, and the settings page's test opens every entry, so no link can point at a row that is gone. Tests: `scripts/lint-rules/settingsFragment.test.mjs`.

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

## importFreeLeaf

Refuses any import statement (named, type-only, namespace, default, side-effect, `import … = require`) in `src/lib/certifications/certification-levels.ts`, the one file it is scoped to. `src/i18n/readiness-labels.ts` reads the certification ladder from that leaf instead of `readiness.ts`; an import there can pull the waiver and medical copy back into the first load of the public diver pages and `/offline-manifest`. A dynamic `import()` and a re-export are left alone. Tests: `scripts/lint-rules/importFreeLeaf.test.mjs`, which also lints the real file clean.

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


## cronGate

Holds every cron route (`src/app/api/cron/**/route.ts`) behind the shared gate. It refuses an export in a route that never calls `cronRoute(...)` (`src/features/platform/cron-route.ts`), and any string, template chunk, identifier or member name that spells `authorization` in any case: the gate compares the bearer secret in constant time, and two routes once compared the header with `!==` and leaked the secret's length. A route file that exports nothing is not read for the first part. Tests: `scripts/lint-rules/cronGate.test.mjs`.

## medicalAlertsHand

Holds the printed medical alerts to paper over production `src` (`.ts`, `.tsx`, tests excluded). It refuses an object member or type member `printedMedicalAlerts: printed…` or `printedMedicalAlerts: read.printed…` outside `MedicalAlertsPacketSheet.tsx` (the trip's `_components/`), the one caller that hands a packet the words; and, in the day's paper (`src/app/shop/[shopSlug]/print/page-body.tsx`), any name or string spelling `printedMedicalAlerts`. A shorthand pass-through (`{ printedMedicalAlerts }`) elsewhere is how the manifest threads the prop and is left alone. Tests: `scripts/lint-rules/medicalAlertsHand.test.mjs`.

## seatsOnSale

Holds H-20261009-certificate-caps-seats on the departure page and its roster (`trips/[id]/page.tsx`, `trips/[id]/_components/TripRosterContent.tsx`). It refuses `isFull(trip)` and an object member or conditional that spells `…capacity: trip.capacity`: seats left are counted against `seatsOnSale(trip)` or `trip.sellableCapacity`, the stated capacity capped at the boat's certificate. A departure stating 14 on a hull certified for 12 once offered "Add diver" at 12 aboard and then refused the seat. Tests: `scripts/lint-rules/seatsOnSale.test.mjs`.

## bookingLinkDoor

Holds ADR 20261104-derived-booking-link-tokens over production `src` (`.ts`, `.tsx`, tests and the door `src/db/bookings/booking-capabilities.ts` excluded): a booking link reaches its row only through the door, because a link carries its row's id in the clear. It refuses `bookingCapabilities.id` (bare or `schema.`) anywhere but a projection (`{ id: bookingCapabilities.id }`) or a sort key (`orderBy(bookingCapabilities.id)`); the table indexed (`bookingCapabilities[…]`), passed to `alias(` or `getTableColumns(`, destructured, or re-bound after `=` or `:` (the retention prune in `src/features/records/retention/store.ts` excepted, which hands it to generic machinery); and the SQL name `booking_capabilities` in a string, template, regex, JSX text or identifier, unless it is the whole string (`"booking_capabilities"`, `"booking_capabilities_live_link_idx"`) or an object key. Tests: `scripts/lint-rules/bookingLinkDoor.test.mjs`.

## forgivingNeverList

Holds ADR 20260906-before-you-ask, decision 3, over production `.tsx` in `src` (tests excluded): no `<ForgivingInput>` carries a `name` (or a hyphenated `…-name`), as a string or a string in braces, from `NEVER_FORGIVING_FIELD_NAMES` in `src/lib/people/forgiving-fields.ts`, or one starting `medical` or `questionnaire` in any case. A guess on a card number, a count, a pressure, a mix, a depth, a medical answer or the emergency contact is a wrong number on a safety document. The rule spells the list; its test imports the list and the predicate and fails when the two part. A name passed through a prop is not read. Tests: `scripts/lint-rules/forgivingNeverList.test.mjs`.

## buttonClassOverride

Refuses, in production `src` (`.ts` and `.tsx`, tests excluded), a call to `buttonClass(...)` (bare, behind an owner, or any name ending in it) whose arguments hold a utility the variant, size or shape already decides: a `text-`, `border-` or `bg-` colour from the `@theme` block of `src/app/globals.css`, a font weight, a vertical or all-round padding, a type size (named or arbitrary), a negative inline margin, a zero inline padding, a 44px or 48px square (`w-11`, `w-12`, `size-11`, `size-12`, `min-w-11`), a radius, or a bare `hover:`. Two utilities for one property resolve by stylesheet order, not by the order written, so the override is inert or wins by luck. It also refuses a JSX element whose `className` carries a negative inline margin around a `ghost` or `danger-ghost` `buttonClass` call, the hand cancel one level up; the outdent is `flush`. The rule spells the colour list; its test reads `globals.css` and fails when a new colour is not refused. A class that reaches `buttonClass` through a prop, or is joined beside the call, is not read. Tests: `scripts/lint-rules/buttonClassOverride.test.mjs`.

## chromeOffset

Holds ADR 20260827-clearwater-surface-language, decision 10, over production `.ts` and `.tsx` in `src/app`, `src/components` (the chrome module included), `src/features` and `e2e` (files with `.test.` excluded): the chrome bar's height is a token, so nothing pinned under it spells a distance. It refuses a string, template, JSX text, regex or string type holding a bracketed `top`, `bottom`, `inset`, `inset-x`, `inset-y`, `pt`, `mt`, `scroll-mt` or `scroll-pt` whose value holds an absolute length (`68px`, `3.5rem`, a bare number) and no `var(--`, and one holding `sticky` or `fixed` (not variant-prefixed) beside a `top-<n>` from the scale other than `top-0` and `top-(…)`. `ScheduleBuilder` once wrote `sticky top-[68px]` three directories from the bar and the roll-call panel pinned at `top-20`; both are silent when wrong. A class split across separate arguments (`cx("sticky", "top-20")`) is not read for the second part. Tests: `scripts/lint-rules/chromeOffset.test.mjs`.

## personRowsFormatNothing

Refuses, in `src/components/person/rows.tsx` only, a `new Intl.*` formatter, `new Date`, `nowDate()`, a `toLocale…String` call, and a string or template text holding `shared.readiness.`. The rows render a `date`, `meta` or money `label` their caller formatted in the shop's locale and zone; a row that formatted one would use the host zone, UTC on every server. A readiness or level word resolves once, through `src/i18n/readiness-labels.ts`, and arrives as the caller's `title`. Tests: `scripts/lint-rules/personRowsFormatNothing.test.mjs`, which plants each shape at the top and inside a function declaration and lints the real file clean.

## bareUnderline

Refuses a JSX `className` that is exactly `underline` (any quote, braces or not) in production `src` `.tsx` (tests excluded). A link inside a sentence that is only underlined looks the same under the pointer as at rest; `proseLinkClass` in `src/components/ui/button.ts` keeps the sentence's ink and repaints on hover. A class list that holds `underline` among others is left alone. Tests: `scripts/lint-rules/bareUnderline.test.mjs`.

## ogCardChrome, ogShopCard, ogOwnCard, ogRootRenderer

The link-preview cards render in someone else's chat window and nowhere else, so no page, screenshot or visual baseline shows a wrong one. A card is `src/app/**/opengraph-image.tsx`, `src/app/**/twitter-image.tsx` or `src/app/link-card/route.tsx`; the must-contain checks report on its handler export (`export default`, or `GET`).

- `ogCardChrome` (every card): imports from `@/app/_og/card` and from `next/og`, calls `await allowSvgRasterization()` (ADR 20260804-og-svg-rasterizer), and names no `borderRadius`, no raw hex colour in a string, template or JSX text, and declares no `WORDMARK` or `CARD_STYLE` of its own. Comments are not read.
- `ogShopCard` (cards under `src/app/s/`): never names `OG_TAGLINE`, calls `ogCredit()`, and holds `{OG_WORDMARK}` at most once (the unknown-shop fallback; this count reads the whole file text, comments included).
- `ogOwnCard` (the other cards): renders `{OG_WORDMARK}` as a JSX child.
- `ogRootRenderer` (`icon`, `apple-icon`, `opengraph-image`, `twitter-image` in the root of `src/app`, any of `.ts`, `.tsx`, `.js`, `.jsx`): no `next/og` import, static, re-export or dynamic. Next attaches a root metadata module to every page entry, so its renderer would be traced into every route; DiveDay's own card is the route handler `src/app/link-card/route.tsx`.

`src/app/_og/card.test.tsx` keeps the mark's geometry and the list of the six cards. Tests: `scripts/lint-rules/ogCardChrome.test.mjs`, `ogShopCard.test.mjs`, `ogOwnCard.test.mjs` (with a real shop card linted under a covered name to show the `!src/app/s/**` exclusion is load-bearing), `ogRootRenderer.test.mjs`.

## phoneJoinsWhole

Refuses a call to `displayStoredPhone` anywhere inside an array literal or a computed member key in production `.ts`/`.tsx` under `src/app` and `src/components`. A list a number is joined into (a contact line, a check-in row, a name-match prompt) reads it with `displayStoredPhoneWhole` (`src/lib/people/forgiving-fields.ts`), whose no-break spaces keep the number on one line; with plain spaces a narrow column broke inside it. A number on its own, in an SMS body or a field's value keeps `displayStoredPhone`. Comments are not read. Tests: `scripts/lint-rules/phoneJoinsWhole.test.mjs`.

## iconLeaf

Scoped to `src/components/DiveDayIcon.tsx`. Refuses an import, re-export or dynamic `import()` whose path ends in `StaffDestinationIcon` or `staff-destinations`. `DiveDayIcon` draws the shared marks the language picker, the info hint and the diver pages use, so it is in every route's first load; the destination artwork and its record stay in `StaffDestinationIcon`. Tests: `scripts/lint-rules/iconLeaf.test.mjs`, which plants each import on the real file.
