---
name: instant-navigation
description: Build routes that paint instantly under Next 16 (loading.tsx, instant = true, layouts, redirects). Use when adding or restructuring a route, on a blocking-prerender-* failure, or when navigation misbehaves.
---

# Instant navigation (Next 16 static shells)

This app runs Next 16.3 with `cacheComponents`, and its framework behavior differs from training
data — when in doubt, read the installed docs at `node_modules/next/dist/docs/`, not memory. The
rules below are the ones sessions have already gotten wrong, each with the shipped fix.

## The contract for every new page

1. **`export const instant = true`** on the page — the written claim that it paints without
   waiting on the request (ADR `20260804-instant-navigation`).
2. **A body-shaped `loading.tsx` in the segment.** That file *is* the `<Suspense>` boundary: it
   is what a client navigation into the segment paints while request-scoped reads stream in.
   Shape it like the body it stands in for, in the page's own primitives with `pending` (a
   `<Pending>` wrapper, `<ShopPageHeader pending>`, `<SectionCard pending>` cards, `<Bone>` lines
   from `src/components/ui/pending.tsx`) — never a spinner, never a typed `bg-surface-sunken` bar.
   Copy the pattern from a sibling segment.
3. `next build` enforces this: a route with no explicit `instant = false` above it must produce a
   non-empty static shell or the build fails with `blocking-prerender-dynamic` /
   `blocking-prerender-client-hook`, naming the component. That failure is the feature working —
   fix the boundary, don't reach for `instant = false`.

## Layouts are where instant dies

- **Never put an `await` above `{children}` in a `layout.tsx`.** No boundary can be placed
  between a layout and its page, so one request-scoped read there costs every route beneath it
  its static shell. Put the read in an async child component inside its own `<Suspense>` with a
  height-holding fallback. (This is how the bearer-token pages — the ones divers open from a text
  on marina Wi-Fi — were once all blocked by a locale read that only fed an error boundary.)
- `instant = false` survives on exactly one layout: `src/app/shop/[shopSlug]/trips/[id]/layout.tsx`.
  Do not add a second without an ADR-level reason. The staff shell used to be one, on the grounds
  that its cross-tenant `notFound()` had to run before `{children}` — the App Shell restructure
  (issue 1446) moved that gate into `_components/ShopChrome.tsx` alongside the reads it protects,
  which is safe because it was never the only copy: every staff page gates itself too, and every
  piece of chrome that could name another tenant is already behind `ownShop`. A security gate is a
  reason to double a refusal, not a reason to block every route beneath it.

## Redirect routes are Route Handlers, not pages

`permanentRedirect()` from a **page body** answers **200, not 308** under `cacheComponents` —
measured in ADR `20260806-one-trip-create-form`. A redirect that must answer a real 308 is a
`route.ts` Route Handler emitting a literal 308, with a request-level status assertion
(`expect(response.status()).toBe(308)`) in its spec, and it re-checks the session server-side
per ADR 20260824-migrate-staff-auth-to-better-auth. Copy an existing one: `src/app/shop/route.ts`. There are no redirects kept for
old URLs: a moved page is not left behind (H-20260815-no-legacy).

## Client navigation races the skeleton

A `<Link>` navigation "arrives" at the segment's `loading.tsx` first; the page's own content
streams in after. Two consequences sessions have paid for:

- **In e2e**: asserting (or crawling) right after a navigation can run against the linkless
  skeleton. Wait for an element that exists only on the destination page's real body — see the
  `debug` skill ("A race is fixed by naming what you wait for") and `pnpm check:repo e2e-hygiene`.
- **In the app**: a `<Link>` transition does not run the browser's fragment scroll or reset
  focus; `src/components/ScrollToHash.tsx` exists for the anchor case.

## A static shell paints a control before React owns it

- [early-clicks.md](early-clicks.md) — a click in the shell before hydration is swallowed in silence; give the control a `data-hydrated` flag and make the spec wait on it, whenever a surface gets a shell.

## cacheComponents can re-render your state away

A page under `cacheComponents` can get a second, fresher render of its dynamic content below its
`<Suspense>` boundary — up to ~1s after first paint looks interactive — silently discarding
client state (a ticked checkbox) held in the page body. State that must survive a same-route
mutate-then-redirect belongs in the segment's `layout.tsx` (which stays mounted across that
re-render). See ADR `20260801-cache-components-activity-state` and the `debug` skill's remount
section before inventing a wait.

Activity keeps a hidden route's state for its next visit. Reset it with a `key`, never an effect
(`pnpm check:repo effects`): the record's id or the `?checkpoint=` the state belongs to, from the
parent (`CheckpointSwitch`); `useRouter().bfcacheId` for a route with no record, which is fresh on
a push and kept on Back (`ImportWizard`, `ScheduleBuilder`); and a panel the URL opens is derived
from the URL (`ScheduleBuilder`'s `?add=`).

## Verifying

`pnpm build` proves the static-shell claims (it fails by route name when one is broken). For the
paint itself, a filtered visual-spec run or `node scripts/screenshot.mjs <path>` shows what the
skeleton actually looks like — a `loading.tsx` that doesn't hold its height causes layout shift
you can see in the capture.
