import type { MetadataRoute } from "next";

/**
 * Lets a crew member install DiveDay to a phone's home screen, alongside the
 * offline service worker (manifest-sw.js). `theme_color` and
 * `background_color` mirror globals.css's light-mode `--primary` and
 * `--background` (a static manifest can't read the runtime theme), and
 * `src/app/layout.tsx`'s `viewport` export carries the same colour as a
 * `<meta name="theme-color">` because Safari reads the tag and not this file.
 *
 * Chrome wants an icon of at least 192×192 before it offers to install, and a
 * 512 for the splash screen. Every `src` below is a committed PNG that
 * `pnpm brand:icons` renders from `_brand/mark.tsx`: `icon.png` and
 * `apple-icon.png` are Next's static metadata convention under `src/app`, and
 * the rest are plain files in `public/` because only this array reads them; the
 * numbered-icon convention would turn each into another `<link rel="icon">` a
 * browser may pick for a tab.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DiveDay — a calmer way to run a dive day",
    short_name: "DiveDay",
    description:
      "Bookings, waivers, cert checks, trip prep, and boat manifests — one calm system for the whole dive shop.",
    // **Not "/", which is the marketing homepage.** A crew member who installs
    // DiveDay and taps the icon was landing on "Run the whole dive day" and
    // "Start a trial" — the one answer that helps nobody who has already
    // installed it. `/shop` is an existing entry point rather than a new
    // surface: `src/proxy.ts` redirects a signed-in staff member from it to
    // their own shop, and bounces a signed-out visitor to sign-in, which
    // returns here afterwards. When the proxy cannot tell which shop (a cold
    // cookie cache), `src/app/shop/route.ts` decides from the session. So an installed launch lands on the shop's own
    // day, and the shop layout's auto-save is what keeps this device's offline
    // copy current — which is exactly what the empty offline-manifest screen
    // tells a crew member to go and do.
    start_url: "/shop",
    // A stable identity, so a later change to `start_url` does not make the
    // phone treat it as a second app.
    id: "/shop",
    display: "standalone",
    // The light ground, `--background` — the colour the splash screen paints
    // behind the mark while an installed launch warms up. It moved with Tide's
    // surface, and a splash still wearing the old warm ground is the one frame
    // a crew member sees before the app they installed.
    background_color: "#f2f2f7",
    theme_color: "#0064d2",
    icons: [
      { src: "/icon.png", sizes: "32x32", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // Drawn to be cropped: the mark sits inside Android's safe zone and the
      // brand colour bleeds to the edge, so the launcher can cut a circle, a
      // squircle or a teardrop out of it. Without a maskable entry Android
      // letterboxes the square mark inside a white circle and shrinks it.
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    // A long press on the icon. Saved boats open with no signal and no session.
    shortcuts: [
      { name: "Today", url: "/shop" },
      { name: "Saved boats", url: "/offline-manifest" },
    ],
  };
}
