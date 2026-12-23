/** A drill never targets a live DiveDay host. */
const LIVE_DOMAIN = "dive.day";

export function drillOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("drill: drillOrigin must be a plain https origin.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("drill: drillOrigin must have no path, query or fragment.");
  }
  const host = url.hostname.replace(/\.+$/, "");
  if (host === LIVE_DOMAIN || host.endsWith(`.${LIVE_DOMAIN}`)) {
    throw new Error("drill: drillOrigin is a live DiveDay host. Refusing.");
  }
  return `https://${host}`;
}
