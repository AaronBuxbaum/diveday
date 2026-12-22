# Marketing page: SEO checklist

Part of the **marketing-page** skill ([SKILL.md](SKILL.md)). Read it for a new page or any metadata change.

## SEO checklist (for new pages or metadata changes)

- Read the bundled Next docs first (`node_modules/next/dist/docs/` — metadata conventions differ
  from training data).
- `generateMetadata` through `publicPageMetadata`: buyer-worded title and description from the
  page's `meta` keys in both bundles; it writes the canonical, `hreflang` and cards.
- New public page → add to the sitemap and to `OWN_PAGES` (`src/i18n/address-locale.ts`); tokened/private pages stay `robots: noindex`.
- Structured data values read from `src/lib/public-site/marketing.ts`, never literals.
