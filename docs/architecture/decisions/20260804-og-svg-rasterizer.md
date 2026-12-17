# 20260804-og-svg-rasterizer — OG cards re-enable libvips' SVG loader

- **Status:** Accepted
- **Date:** 2026-08-04

## Context

Every `ImageResponse` surface — at the time, the five OpenGraph cards plus
`icon.tsx` and `apple-icon.tsx`; see the amendment below for what renders at
request time now — renders the same way: satori emits SVG, and `@vercel/og`
(bundled into `next/og`) rasterizes that SVG to PNG. It prefers **sharp** for
that step and falls back to its bundled resvg WASM only when `import("sharp")`
fails. Sharp resolves in this app, because the upload pipeline needs it
(`src/lib/platform/storage/process-image.ts`), so the sharp path is always the one taken.

Next's image optimizer, the first time it runs in a process
(`next/dist/server/image-optimizer.js`, `getSharp()`), does this:

```js
_sharp.block({ operation: ["VipsForeignLoad"] })
_sharp.unblock({ operation: [
  "VipsForeignLoadHeif", "VipsForeignLoadJpeg", "VipsForeignLoadNsgif",
  "VipsForeignLoadPng",  "VipsForeignLoadTiff", "VipsForeignLoadWebp" ] })
```

Every loader off; raster formats back on; **SVG deliberately not among them**,
because librsvg parsing untrusted bytes is a known attack surface. That call
mutates **process-global libvips state**. So from the first `next/image`
optimization onward, no OG card in that process can be rasterized.

The failure is unusually hostile to diagnose:

- The throw happens *inside the response stream*, after the 200 and its headers
  are already on the wire. No error page can be rendered, so the socket is
  destroyed and the client sees only `socket hang up`.
- The server-side cause is sharp's `Input buffer contains unsupported image
  format`, which reads like a corrupt image — it sent the investigation through
  librsvg installs, sharp variants, musl/glibc prebuilts, fonts, and Cache
  Components before the real cause.
- `sharp.format.svg.input` still reports `true` after the block. The capability
  table is built at module init and never revised, so it actively misreports.
- It is order-dependent, therefore intermittent: a process that has not yet
  optimized an image renders cards fine. It reproduced on some CI shards and not
  others, and never locally.

It also explains the timing: this route shipped working, and only started
failing when sharp was added for the upload pipeline (`835b2b0`). Before that,
`@vercel/og` used resvg WASM, which libvips blocking cannot touch.

`images.dangerouslyAllowSVG` does not help — it gates whether `next/image` will
*serve* an upstream SVG, and has no bearing on the unconditional `block()` in
`getSharp()`.

## Decision

Call `sharp.unblock({ operation: ["VipsForeignLoadSvg"] })` on the render path of
every `ImageResponse` surface, via `allowSvgRasterization()` in
`src/features/public-site/og-rasterizer.ts`.

On the render path, not at startup: Next's `block()` runs lazily on first
optimization and would simply overwrite an earlier unblock.

Only `VipsForeignLoadSvg`. Unblocking the `VipsForeignLoad` parent would hand
back every loader the optimizer turned off, including PDF and the rest of
libvips' untrusted set — far wider than the cards need. A test asserts that
narrowness rather than trusting the argument.

## Consequences

This re-enables librsvg **process-wide**; `sharp.block`/`unblock` offer no
narrower scope. The concrete exposure is `process-image.ts`, whose
`sharp(input).metadata()` read happens *before* its `DECODABLE_FORMATS`
allowlist (`jpeg`/`png`/`webp`/`heif`) rejects SVG. An uploaded SVG is still
refused, but librsvg parses its header first. That was weighed and accepted by
the owner as the cost of working link previews.

Because the exposure is accepted rather than eliminated, a `security-reviewer`
pass is warranted on any future change that widens what `process-image.ts`
accepts, or that adds a new caller feeding user-supplied bytes to sharp.

`src/features/public-site/og-rasterizer.test.ts` reproduces the optimizer's exact block sequence
against real sharp. If a Next upgrade changes that list, it fails there — in a
unit test that names the cause — rather than as a severed socket in production.

## Alternatives considered

- **Pre-sniff magic bytes in `process-image.ts`** before handing bytes to sharp,
  keeping the unblock but denying librsvg any untrusted input. This removes
  nearly all of the exposure above and remains the natural follow-up if the
  upload path is ever hardened further.
- **Render the cards with satori + resvg directly**, never touching libvips.
  Immune to future libvips policy changes, but adds a runtime dependency and
  reimplements what `next/og` already does.
- **`images.dangerouslyAllowSVG`** — does not apply; see Context.

## Amendment — 2026-09-11: the root icons are rendered ahead of time, not per request

The favicon and the Apple touch icon are no longer `ImageResponse` metadata
modules. Next attaches a metadata module to **every page entry**, so `icon.tsx`
and `apple-icon.tsx` importing `next/og` put 3.07 MiB of satori, font and WASM
into every closure in the app, including the ones that render no image at all
(issues #1355, #1361). They are now four committed PNGs — `src/app/icon.png`,
`src/app/apple-icon.png`, `public/icon-192.png`, `public/icon-512.png`.

Nothing about this decision changes. The PNGs are rendered by
`scripts/render-brand-icons.tsx` (`pnpm brand:icons`) through the same satori +
sharp pipeline, and that script calls `allowSvgRasterization()` first for the
same reason a route would: it is the same libvips block, just moved to a
developer's machine. What still rasterizes at request time is
`src/app/link-card/route.tsx`, `/s/[shopSlug]/year-card`, `/shop/[shopSlug]/reports/card` and the three
`opengraph-image` routes, and each of them calls it.

It did **not** get `next/og` out of every page entry, which is what issue #1361
set out to do. Measured on the build that landed the PNGs: 46 of 183 closures
still traced `@vercel/og`, unchanged, because `src/app/opengraph-image.tsx` was
also a metadata module and Next attaches it to every page entry exactly as it
attached the icons. See the next amendment for that half.

## Amendment — 2026-09-12: DiveDay's own card is a route handler

`src/app/opengraph-image.tsx` is now `src/app/link-card/route.tsx` (issue
#1709). A metadata module is attached to every page entry in its segment's
subtree, and the root segment's subtree is the whole app, so that one file put
satori, its bundled font, `resvg.wasm` and `yoga.wasm` into the traced closure
of every route — `/sign-in`, a staff settings form, every page that renders no
image. A route handler is its own closure and is attached to nothing.

`allowSvgRasterization()` is still the first call on the card's render path;
this amendment moves *who imports the renderer*, not what the renderer needs.
The card's artwork, its 1200x630 size and its `alt` text are unchanged.

What the move costs is that Next no longer generates the URL, so the metadata
has to name it: `sharedLinkCardImage` in `src/lib/public-site/site-metadata.ts` carries the
path, the size and the `alt` the convention file used to export, the root layout
names it as the app-wide floor, and `/` joins every other marketing page in
spreading `sharedLinkCard`. Two consequences worth knowing. The hand-written
path carries no `?<contenthash>`, so a chat client holding cached bytes keeps
them until its own cache turns over — which every marketing page except `/`
already lived with. And the card must never be folded into `openGraphSite`:
Next skips a segment's own `opengraph-image` file whenever that level's
`openGraph` block names `images`, so a card in the constant every page spreads
would shadow the per-shop, per-departure and recap cards.

The three remaining `opengraph-image.tsx` cards — `/recap/[token]`,
`/s/[shopSlug]`, `/s/[shopSlug]/trips/[id]` — stay convention files. Each
reaches only its own subtree, which is the cost of the card that subtree
renders. Biome rule `ogRootRenderer` refuses a metadata module in the root
segment that imports `next/og`, and `ogCardChrome` holds the moved card to the
same shared chrome as the other three.

The cost this buys is drift: the mark is now bytes in the repository, so a
change to `src/app/_brand/mark.tsx` or `_brand/colors.ts` does not reach the
favicon until somebody runs the script, and no guard compares the committed
bytes against a fresh render. Re-run `pnpm brand:icons` and commit the PNGs in
the same change as any edit to the mark.

## Amendment — 2026-12-04: the maskable launcher icon is a committed PNG

The maskable icon was the last request-time rasterizer of the mark. It is now
`public/icon-maskable-512.png`, rendered by `pnpm brand:icons` beside the other
icons, and its route is gone. The mark does not change between deploys, so a
live renderer bought nothing but a function closure.
