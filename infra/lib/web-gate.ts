/**
 * The app reads the caller's address and host from two headers, so both are overwritten whatever the browser
 * sent: a request cannot choose its own rate-limit bucket or origin.
 */
const PASS_ON = `
  headers["x-forwarded-host"] = { value: headers.host.value };
  headers["x-vercel-forwarded-for"] = { value: event.viewer.ip };
  return request;
}`;

export function frontCode(): string {
  return `
function handler(event) {
  var request = event.request;
  var headers = request.headers;${PASS_ON}`.trim();
}

/**
 * What CloudFront runs before every app request on a private copy. A visitor opens `/?key=<key>` once and a cookie
 * lets them back in. `HEAD` passes, since the page refresher asks that way and it returns no page.
 */
export function gateCode(key: string): string {
  return `
function handler(event) {
  var request = event.request;
  var headers = request.headers;
  var key = "${key}";
  var cookie = request.cookies["diveday-trial"];
  var given = request.querystring.key;
  if (given && given.value === key) {
    return {
      statusCode: 302,
      statusDescription: "Found",
      headers: { location: { value: request.uri }, "cache-control": { value: "no-store" } },
      cookies: {
        "diveday-trial": { value: key, attributes: "Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000" }
      }
    };
  }
  if (request.method !== "HEAD" && !(cookie && cookie.value === key)) {
    return {
      statusCode: 403,
      statusDescription: "Forbidden",
      headers: { "cache-control": { value: "no-store" }, "x-robots-tag": { value: "noindex" } }
    };
  }${PASS_ON}`.trim();
}
