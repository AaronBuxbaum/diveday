---
paths:
  - "src/app/**"
  - "src/components/**"
---

# Rules for `src/app/` and `src/components/`

The table at the end lists what a machine holds; the reasoning, the ADRs and the longer form of every row are in
[docs/agents/repo-checks/rules-surfaces.md](../../docs/agents/repo-checks/rules-surfaces.md).

## Where things are

AGENTS.md and [the route map](../../docs/agents/route-map.md) say where (diver and staff pages, the
schedule builder, date requests, site briefings, bearer-token routes). What they do not say:

- **Where a diver can go**: `src/components/PublicShopNav.tsx`, assembled in
  `src/app/s/[shopSlug]/layout.tsx`; never a per-page cross-link.
- **Where staff can go**: a destination goes in `src/lib/platform/staff-destinations.ts`, never in a
  consumer (`src/components/ShopSectionNav.tsx`, `src/components/search/CommandPalette.tsx`):
  Biome rule `staffDestination`.
- **Bearer-token pages**: read [the capability runbook](../../docs/engineering/capability-telemetry-runbook.md)
  first; no structured data or telemetry carrying the token.
- **A staff page opens with** `requireShopSurface` (`src/features/accounts/session.ts`); every refusal throws, a
  cross-tenant miss is `notFound()` (`src/features/accounts/session.test.ts`).
- **A retired staff URL is deleted, not redirected** (H-20260815-no-legacy); the full rule is in
  [repo checks](../../docs/agents/repo-checks/rules-db.md#there-is-no-legacy-delete-it).
- **Server actions**: a sibling `*-actions.ts` with file-level `"use server"`, `src/app/actions/`
  when shared; inline is the exception and names why (ADR 20260803-invoicing-role-gate). A staff
  mutation is a `defineAction` declaration (`src/features/platform/server-action.ts`), and every export
  of a `"use server"` file is a declaration or a type (`serverExport` lint rule; the pre-sign-in files it lists excepted);
  an Undo is an undo offer (`src/features/platform/undo.ts`) with a registry inverse. Seating a diver: `src/app/actions/seat-diver.ts`.
- **Adding one usually uses a panel on its object's index**, opened by `?add=`
  (`src/components/AddPanel.tsx`, `src/lib/platform/add-panel.ts`). Long forms that warrant draft protection
  can use a create page; the dive-site editor is one.
- **The builder is the one place a trip is created**; another reading of the schedule is a view in
  `schedule/_components/ScheduleViews.tsx`.
- **A departure is five phases plus Edit trip** (ADR 20261117-trip-page-clock): Filling, Getting
  ready, Check-in, On the water and Wrapped up (`?phase=`, `src/lib/trips/trip-clock.ts`), each a panel in
  `trips/[id]/_components/phases/`, and Edit trip (`?view=edit`). Roll call records one named person
  per action (ADR 20261114-trip-folio-and-individual-deck); add ordinary work to its phase.
- **The shop home** is `_components/today/DaySpine.tsx`: departures, then one "Needs you" list.
- **Back-office queues** sit with their object and render nothing when empty, never on Reports.
- **A date request is never the wait list.**
- **A site briefing** is written in `SiteFields.tsx`, every sentence off the site row.
- **Tokens and wrappers**: `src/app/globals.css`, `src/components/ui/`; readiness words in
  `src/i18n/readiness-labels.ts`; heading levels in `src/components/ui/typography.ts`.
- **Paging**: `src/components/Pager.tsx` + `offsetPage`; a count shares the row query's exact scope.
- **Link previews**: `allowSvgRasterization()` before every `ImageResponse`; no root metadata
  module imports `next/og` (`src/app/_og/card.test.tsx`); every `openGraph` block spreads
  `openGraphSite` (`pnpm check:repo`).
- **A surface that does not exist yet**: [docs/design/design-artifacts.md](../../docs/design/design-artifacts.md) first.

## Rules

- **A surface draws its empty, loading, validation, error and success states**, not only the
  happy path.
- **Semantic tokens only**, no raw hex or palette classes: `pnpm check:styles` (ADR-0004).
- **Fields, buttons, controls and panels go through the wrappers**; never a `text-<colour>` into
  `buttonClass()` (`button.test.ts`); sections space with `space-y-10`.
- **An error is a toast, never a component left on the page** (Aaron, 2026-11-13): `ErrorToast`
  (`src/components/Toast.tsx`), reached through `FormStatus`, a `danger` `ShopNotice` or directly; a
  `role="alert"` element in `src/app`/`src/components`/`src/features` fails Biome rule `errorToast`. Only a
  field's own validation hint stays beside its control (`Field`'s `error`).
- **A text field says which it is**: native `required` (draws `*`) or `hint="(optional)"`, never
  neither (Aaron, 2026-11-17): `form-source.test.ts`; [forms-and-controls.md](../../docs/design/forms-and-controls.md#required-fields).
- **A form's outcome** (`FormStatus`) is routed by
  `noticeForForm`, brought on screen by `StatusInView`; scroll-preservation guard.
- **A new page ships with `loading.tsx` and `export const instant = true`; no `await` above
  `{children}` in a layout**: loading-skeleton guard and `next build`.
- **No literal locale; every rendered date passes `shop.timezone`**: `pnpm check:locale`,
  Biome rule `timezone`.
- **Copy comes from a message bundle, in every locale at once**: `pnpm check:copy`,
  `pnpm check:locale`; a diver Client Component needs `DiverIntlProvider` above it
  (`scripts/check-intl-providers.mjs`). Waiver and medical wording stays English (H-20260730-jurisdiction-waiver-text-medical, H-20260724-current-typed-name-explicit).
- **Every sentence earns its place, or it is deleted**: the **copy-restraint** skill; an
  accessibility trade goes in [docs/design/accessibility-tradeoffs.md](../../docs/design/accessibility-tradeoffs.md).
- **Delete says Delete**: the `softDelete` lint rule (ADR 20260820-every-delete-is-soft).
- **A trouble state is photographed through a fact on `/api/test/shop`**, never seeded into
  the demo shop.
- **A new feature a shop could run without gets a Features switch (default on), or a `core`
  entry saying why not**, in `src/lib/shop-setup/feature-coverage.ts`; off, its page redirects with no
  error and every door to it is gone: `feature-coverage.test.ts`, typecheck
  ([working-rules.md](../../docs/agents/working-rules.md#hard-rules)).
- **Look at what you changed**: `node scripts/screenshot.mjs`, the **design-review** skill, an
  `e2e/` spec and a visual capture (`pnpm check:route-coverage`); safety surfaces get
  `dive-domain-expert`.
- **A page or feature adds no effect and no timer** (`pnpm check:effects`): derive during render,
  act in the event handler, or call a named hook from `src/components` or `src/lib`.

<!-- Held by a machine: generated by scripts/rule-tables.mjs from RULE_FILES; pnpm regen rewrites it -->
## Held by a machine

| Holder | Holds |
| --- | --- |
| pnpm check:bundle-reach | Every message-bundle key has a reader. |
| pnpm check:critical-text | Keep the concrete, phone-sized part of design principle 2 testable. |
| pnpm check:effects | Product code under `src/app` and `src/features` adds no effect and no timer. |
| pnpm check:form-controls | **Two form-control mistakes an axe scan cannot see**, and since the suite's scan was removed on 2026-10-24, the only automated check on form controls. |
| pnpm check:image-sizes | **Every `sizes` attribute is checked against the slot it actually fills** (issue #1350). |
| pnpm check:loading-skeletons | Every route paints instantly as a picture of itself: each `page.tsx` claims `instant = true` and ships a sibling `loading.tsx` at the page's own width, and no layout is async unless it is a known blocking shell (ADR 20260804-instant-navigation). |
| pnpm check:notice-codes | Every staff `?notice=` code that tsc cannot see is spelled one way: lower-case kebab, `/^[a-z0-9-]+$/`. |
| pnpm check:page-length | A route stays thin: no `page.tsx` under `src/app` grows past {@link PAGE_LINE_LIMIT} lines, and no top-level function anywhere in the app's source grows past {@link FUNCTION_LINE_LIMIT}. |
| pnpm check:scroll-preservation | A same-page form submit must never send the reader back to the top of the page: `PreserveFormScroll` (src/components/PreserveFormScroll.tsx) is mounted from `src/app/layout.tsx`, the root layout, and from exactly that one file, so every route gets it with nothing to add at a new layout. |
| pnpm check:shop-reads | **One shop read per pass on the public storefront** (issue #1737). |
| pnpm check:styles | Styling goes through the design system: semantic colour tokens, the closed heading ramp, opaque tints under coloured ink, direction-agnostic layout, and the leaving curve on every exit. |
| pnpm check:tenant-gates | **Every staff page asks whether the slug in the URL is its reader's own shop**, by calling `requireShopSurface` (`src/features/accounts/session.ts`) in the module it renders. |
| pnpm check:uuid-segments | Every dynamic route segment that names a database row -- `[id]`, `[tripId]`, `[personId]` -- must be narrowed with `uuidParam()` before the page's first read, so an unparseable id renders the page's own `notFound()`. |
| Biome rule `actionInTry` | call this server action through callAction from @/components/call-action, which lets a sign-in redirect through, instead of a try whose catch swallows it. |
| Biome rule `errorToast` | an error is a toast, never a component that stays on the page. |
| Biome rule `fakeLink` | a link that goes nowhere scrolls the page to the top and loses the reader's place. |
| Biome rule `formEncType` | every form here posts through a function action, which sends multipart itself, and React warns when a form or button names an encType beside one. |
| Biome rule `noticeParam` | build the URL with noticeUrl(path, code) from src/lib/platform/staff-notices.ts, which encodes the code and holds a literal one to lower-case kebab in tsc; a hand-set notice param escapes both, and a code the destination page does not spell renders no banner. |
| Biome rule `numberedList` | a column of browser numerals looks clickable and is rarely truly ordered. |
| Biome rule `numberedListCss` | numberedList: a column of browser numerals looks clickable and is rarely truly ordered. |
| Biome rule `openGraph` | spread openGraphSite (@/lib/public-site/site-metadata) or sharedLinkCard (@/lib/public-site/marketing) in this block, or the page loses og:site_name and og:type. |
| Biome rule `redirectInTry` | this call unwinds the render by throwing, and the try around it catches the refusal itself. |
| Biome rule `redirectSlugs` | build this Location with shopPath(shopSlug, ...) from @/lib/platform/staff-notices, which escapes each segment, instead of interpolating the raw slug. |
| Biome rule `serverExport` | an export of a 'use server' file is a declaration. |
| Biome rule `staffDestination` | a staff nav, tab bar or palette never writes a staff path. |
| Biome rule `timezone` | this date names no timeZone, so it renders in the host zone (UTC on every server). |
| Biome rule `tokenNotFound` | a capability page answers its own dead token in the page with its expired-link card; notFound() sends a diver holding a real but expired link to the marketing 404 (issue 914). |
<!-- end of generated table -->
