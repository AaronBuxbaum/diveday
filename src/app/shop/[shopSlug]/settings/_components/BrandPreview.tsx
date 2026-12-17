import { SUB_TITLE_CLASS } from "@/components/ui/typography";
import {
  BRAND_DARK_GROUND,
  BRAND_DARK_INK,
  BRAND_DEFAULT_SURFACE,
  BRAND_INK,
  type BrandDisplayFontCode,
  brandDisplayFontFamily,
  brandDisplayFontStylesheet,
  DIVEDAY_BRAND_COLOR,
  deriveBrandTheme,
  deriveDarkBrandTheme,
  isBrandDisplayFontCode,
} from "@/lib/shop-setup/brand";

/**
 * **What the shop's brand reads as, before it opens the storefront.** A live preview would mean
 * running the contrast rule in the browser, which is a second copy of the one rule the ADR keeps in
 * one place; saving is one tap away.
 */
export function BrandPreview({
  shopName,
  brandColor,
  brandDisplayFont,
  welcomeText = null,
  welcomeSigner = null,
  label,
  nightLabel,
}: {
  shopName: string;
  brandColor: string | null;
  brandDisplayFont: string | null;
  /** The saved welcome note and its signer, drawn under the name; blank draws none. */
  welcomeText?: string | null;
  welcomeSigner?: string | null;
  label: string;
  nightLabel: string;
}) {
  const color = brandColor ?? DIVEDAY_BRAND_COLOR;
  const day = deriveBrandTheme(color);
  const night = deriveDarkBrandTheme(color);
  const face: BrandDisplayFontCode | null = isBrandDisplayFontCode(brandDisplayFont)
    ? brandDisplayFont
    : null;
  const fontFamily = face ? brandDisplayFontFamily(face) : undefined;
  const note = welcomeText?.trim() || null;
  const signer = note ? welcomeSigner?.trim() || null : null;
  return (
    <figure className="mt-2">
      {face ? (
        <link rel="stylesheet" href={brandDisplayFontStylesheet(face)} precedence="brand-font" />
      ) : null}
      <figcaption className="text-sm font-medium text-muted">{label}</figcaption>
      <div className="device-text-profile-grid mt-2 grid gap-3 sm:grid-cols-2">
        {[
          { theme: day, ground: BRAND_DEFAULT_SURFACE, ink: BRAND_INK, caption: null },
          { theme: night, ground: BRAND_DARK_GROUND, ink: BRAND_DARK_INK, caption: nightLabel },
        ].map(({ theme, ground, ink, caption }) => (
          <div
            key={ground}
            // The storefront's own grounds, from the derivation's constants
            // rather than the staff page's tokens: a staffer reading Settings
            // at night still sees the day tile as the day tile.
            style={{ backgroundColor: ground, color: ink }}
            className="flex min-h-24 flex-col justify-between gap-3 rounded-inset border border-border p-4"
          >
            <p className={SUB_TITLE_CLASS} style={{ fontFamily }}>
              {shopName}
            </p>
            {note ? (
              <div className="text-sm">
                <p className="line-clamp-3 whitespace-pre-line break-words">{note}</p>
                {signer ? <p className="mt-1 opacity-70">{signer}</p> : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex min-h-9 items-center rounded-lg px-3 text-sm font-medium"
                style={{ backgroundColor: theme.primary, color: theme.primaryForeground }}
              >
                Aa
              </span>
              <span
                className="inline-flex min-h-9 items-center rounded-lg px-3 text-sm font-medium"
                style={{ backgroundColor: theme.primaryTint, color: theme.primary }}
              >
                Aa
              </span>
              {caption ? <span className="ms-auto text-xs opacity-70">{caption}</span> : null}
            </div>
          </div>
        ))}
      </div>
    </figure>
  );
}
