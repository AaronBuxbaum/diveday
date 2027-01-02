/**
 * The signed-in staffer's shop slug, readable by a script, so a page built ahead of time can offer the way
 * back to their shop. It admits nobody: it is a link's address, and the session is checked where it leads.
 */
export const SHOP_DOOR_COOKIE = "diveday_shop";

/** As long as a session can last without a visit; the proxy removes it once the session is gone. */
export const SHOP_DOOR_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

const SHOP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function shopDoorSlug(value: string | null | undefined): string | null {
  return value && SHOP_SLUG.test(value) ? value : null;
}
