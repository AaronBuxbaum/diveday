import { escapeHtml } from "@/lib/platform/html";
import { deriveBrandTheme, deriveDarkBrandTheme } from "@/lib/shop-setup/brand";

// i18n-exempt-file: the terminal email renderer words its own text per recipient locale (ADR 20260731-notification-locale); values are escaped.

/** The light `--primary`, duplicated: an email cannot reference globals.css (see `scripts/check-styles.mjs`). */
const BRAND_PRIMARY_COLOR = "#0b6e8a";
const BRAND_PAGE_COLOR = "#f4f6f4";
const BRAND_INK_COLOR = "#16232c";
const BRAND_CONTAINER_COLOR = "#FFFFFF";
const BRAND_BORDER_COLOR = "#dde2df";

/** The Logbook dark theme's palette (ADR 20261001-logbook). */
const DARK_PAGE_COLOR = "#0f171c";
const DARK_INK_COLOR = "#e4ebef";
const DARK_PRIMARY_COLOR = "#4fbcd8";
const DARK_PANEL_COLOR = "#162129";
const DARK_BORDER_COLOR = "#25333c";

/** Bulletproof table-wrapped CTA button for Outlook, Apple Mail, Gmail and mobile. */
export function emailButton(url: string, label: string): string {
  return `<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin: 24px 0;"><tr><td align="center" style="border-radius: 12px; background-color: ${BRAND_PRIMARY_COLOR};"><a href="${escapeHtml(url)}" target="_blank" class="dd-btn" style="display: inline-block; padding: 12px 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 600; color: #ffffff !important; text-decoration: none; border-radius: 12px; background-color: ${BRAND_PRIMARY_COLOR};">${escapeHtml(label)}</a></td></tr></table>`;
}

/**
 * The bubble-trail mark as table cells: Outlook strips `<svg>` and blocked images break `<img>`.
 * Matches `LOGO_MARK_CIRCLES`; without `border-radius` it degrades to three coloured squares.
 */
const EMAIL_MARK_HTML =
  '<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-right: 10px;"><tr>' +
  '<td width="10" height="24" valign="bottom" style="width: 10px;"><div style="width: 10px; height: 10px; border-radius: 50%; background-color: #0b6e8a; font-size: 1px; line-height: 1px;">&nbsp;</div></td>' +
  '<td width="3" style="width: 3px; font-size: 1px; line-height: 1px;">&nbsp;</td>' +
  '<td width="7" height="24" valign="middle" style="width: 7px;"><div style="width: 7px; height: 7px; border-radius: 50%; background-color: #0b6e8a; opacity: 0.75; font-size: 1px; line-height: 1px;">&nbsp;</div></td>' +
  '<td width="3" style="width: 3px; font-size: 1px; line-height: 1px;">&nbsp;</td>' +
  '<td width="4" height="24" valign="top" style="width: 4px;"><div style="width: 4px; height: 4px; border-radius: 50%; background-color: #ff6b6b; font-size: 1px; line-height: 1px;">&nbsp;</div></td>' +
  "</tr></table>";

/** The fill behind a panel (a packing list, course materials, where to meet). */
const PANEL_FILL_COLOR = "#f3f4f6";

/** One tinted panel; shared so the wrapper recolours every panel and none forgets `dd-panel`. */
export function emailPanel(headingHtml: string, innerHtml: string): string {
  return `<div class="dd-panel" style="margin-top: 20px; padding: 15px; border-left: 4px solid ${BRAND_PRIMARY_COLOR}; background-color: ${PANEL_FILL_COLOR}; border-radius: 8px;"><strong>${headingHtml}</strong>${innerHtml}</div>`;
}

/** What the wrapper needs to dress a message as the shop's own; absent for DiveDay's own mail. */
export type EmailShopBrand = {
  /** An absolute `https:` URL, already vetted as first-party (`emailLogoUrl`). */
  logoUrl?: string;
  /** `#rrggbb`; absent keeps DiveDay's own teal. */
  color?: string;
  /** The credit line at the foot, in the recipient's language ("Bookings by DiveDay"). */
  credit: string;
};

/** The shop colour adjusted to read on white and on the dark panel (`deriveBrandTheme`, `deriveDarkBrandTheme`). */
function emailPalette(color: string | undefined) {
  if (!color) {
    return {
      primary: BRAND_PRIMARY_COLOR,
      panel: PANEL_FILL_COLOR,
      darkPrimary: DARK_PRIMARY_COLOR,
      darkOnPrimary: DARK_PAGE_COLOR,
    };
  }
  const light = deriveBrandTheme(color, { surface: BRAND_CONTAINER_COLOR });
  const dark = deriveDarkBrandTheme(color);
  return {
    primary: light.primary,
    panel: light.primaryTint,
    darkPrimary: dark.primary,
    darkOnPrimary: dark.primaryForeground,
  };
}

/** Recolour accents only inside `style="…"` attributes, which escaped free text can never write. */
function recolor(html: string, palette: ReturnType<typeof emailPalette>): string {
  return html.replace(/style="[^"]*"/g, (attribute) =>
    attribute
      .replaceAll(BRAND_PRIMARY_COLOR, palette.primary)
      .replaceAll(PANEL_FILL_COLOR, palette.panel),
  );
}

function headStyle(palette: ReturnType<typeof emailPalette>): string {
  return `<style>:root{color-scheme:light dark;}a{color:${palette.primary};}.dd-btn{background-color:${palette.primary}!important;color:#ffffff!important;}@media (prefers-color-scheme:dark){.dd-page{background-color:${DARK_PAGE_COLOR}!important;color:${DARK_INK_COLOR}!important;}.dd-card{background-color:${DARK_PANEL_COLOR}!important;border-color:${DARK_BORDER_COLOR}!important;color:${DARK_INK_COLOR}!important;}.dd-shop{color:${palette.darkPrimary}!important;}.dd-panel{background-color:${DARK_PANEL_COLOR}!important;border-left-color:${palette.darkPrimary}!important;}.dd-btn{background-color:${palette.darkPrimary}!important;color:${palette.darkOnPrimary}!important;}a{color:${palette.darkPrimary}!important;}}</style>`;
}

/**
 * Wraps a body fragment in an HTML document. Sent as a shop, its logo and name lead and DiveDay is a
 * foot credit; the logo `<img>` has empty `alt` beside the name in text, so blocked images break nothing.
 */
export function wrapEmailHtml(
  bodyHtml: string,
  options: { shopName: string; locale: string; brand?: EmailShopBrand },
): string {
  const { brand } = options;
  const palette = emailPalette(brand?.color);
  const name = `<p class="dd-shop" style="margin: 0; font-size: 13px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: ${palette.primary};">${escapeHtml(options.shopName)}</p>`;
  const lead = brand
    ? brand.logoUrl
      ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" height="40" style="display: block; height: 40px; width: auto; max-width: 160px; border: 0; margin-right: 12px;">`
      : ""
    : EMAIL_MARK_HTML;
  const header = `<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom: 24px;"><tr>${lead ? `<td style="vertical-align: middle;">${lead}</td>` : ""}<td style="vertical-align: middle;">${name}</td></tr></table>`;
  const credit = brand
    ? `<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin: 16px auto 0; opacity: 0.7;"><tr><td style="vertical-align: middle;">${EMAIL_MARK_HTML}</td><td style="vertical-align: middle; font-size: 12px;">${escapeHtml(brand.credit)}</td></tr></table>`
    : "";
  const body = brand ? recolor(bodyHtml, palette) : bodyHtml;
  return `<!doctype html><html lang="${escapeHtml(options.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">${headStyle(palette)}</head><body class="dd-page" style="margin: 0; padding: 0; background-color: ${BRAND_PAGE_COLOR}; color: ${BRAND_INK_COLOR}; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;"><div style="max-width: 560px; margin: 0 auto; padding: 32px 20px;"><div class="dd-card" style="background-color: ${BRAND_CONTAINER_COLOR}; border: 1px solid ${BRAND_BORDER_COLOR}; border-radius: 16px; padding: 32px 24px;">${header}<div style="font-size: 15px; line-height: 1.6;">${body}</div></div>${credit}</div></body></html>`;
}

export type NotificationEmail = {
  subject: string;
  text: string;
  html: string;
};
