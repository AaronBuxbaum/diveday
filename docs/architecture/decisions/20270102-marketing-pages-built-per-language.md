# 20270102-marketing-pages-built-per-language — DiveDay's own pages are built whole, once per language, and the proxy picks the copy

- **Status:** Accepted (Aaron Buxbaum, 2027-01-02: "marketing pages should load instantly and statically")
- **Date:** 2027-01-02

## Context

The marketing pages painted a prebuilt shell and then waited for the app, because three things in
them depended on the visitor: the language, the signed-in header, and the not-found page Next sends
with every route. A cold server therefore delayed the words a buyer came to read.

## Decision

- **Every page in `src/app/(marketing)` is complete at build time**, except those under `(live)`:
  status, The water today, and Find your booking answer per visit.
- **One component, one page per language.** The English page is at the public address. Its Spanish
  copy is at `/es/<address>`, which no link, sitemap or canonical names; its canonical is `?lang=es`.
  A page takes its language as a prop and never reads the request.
- **`src/proxy.ts` rewrites a Spanish reader to the copy**, in the order
  [20260812-reader-chosen-language](20260812-reader-chosen-language.md) gives: pick, address, header.
- **The signed-in way back is filled in by the browser.** The proxy keeps the shop's slug in the
  script-readable cookie `diveday_shop`, and `ShopDoor` swaps the link in. The cookie is an address and
  admits nobody: the shop checks the session. Signing out removes it.
- **`diveday_locale` is script-readable too**, so the root document names a picked language before paint.
- **`src/app/global-not-found.tsx` answers an address no route has.** A root `not-found.tsx` travels with
  every page and carries its request reads along.
- **Picking a language throws no kept page away**: `setLocaleAction` calls `refresh()`, not
  `revalidatePath`, which had emptied every page for every visitor.
- These pages have no `loading.tsx` and no `<Suspense>` (`scripts/check-loading-skeletons.mjs`): a boundary
  puts a placeholder ahead of the words even in prebuilt HTML. The feature and guide pages, whose
  address varies, declare `instant = false`; without it they answer 500 once refreshed.

## Alternatives considered

- **A `[locale]` route parameter filled by the proxy.** It makes every page's address vary, for two
  languages that thin pages already cover.
- **Both languages in one page, one hidden.** Twice the bytes, and search engines read both.
- **Picking the language in the browser.** A Spanish reader would see English first.

## Consequences

- A third language is another folder of thin pages.
- The proxy still runs for every page. A CDN that answers before it must key on language.
- A signed-in staffer may see "Sign in" for a moment before their shop's link replaces it. Someone
  whose session ended elsewhere keeps the link until their next page, and it leads to sign-in.
- "Open the importer" on a switching guide is offered to any signed-in staffer; the importer refuses
  those who are neither owner nor manager, and says why.

Escape hatch: move a page under `(live)` and it may read the request again.
