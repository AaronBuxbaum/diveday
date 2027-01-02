import { expect, it, vi } from "vitest";
import { ADDRESS_LOCALE_HEADER } from "@/i18n/address-locale";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { request, run } from "./proxy.test-support";

vi.mock("./features/public-site/public-route-existence", () => ({
  rememberedPublicRouteLookup: async () => ({ exists: true, shopExists: true, hidden: false }),
}));

const NAVIGATION = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
const forwarded = (res: Response) =>
  res.headers.get(`x-middleware-request-${ADDRESS_LOCALE_HEADER}`);

it("tells the page which language its address names, and never takes a visitor's word for it", async () => {
  expect(forwarded(await run(request("/product?lang=es")))).toBe("es-ES");
  expect(forwarded(await run(request("/product", { [ADDRESS_LOCALE_HEADER]: "es-ES" })))).toBe("");
  expect(forwarded(await run(request("/s/blue-mantis?lang=es")))).toBe("");
});

it("keeps the language for the next page, until the browser closes", async () => {
  const res = await run(request("/product?lang=es", NAVIGATION));
  const cookie = res.headers.get("set-cookie") ?? "";
  expect(cookie).toContain(`${LOCALE_COOKIE}=es-ES`);
  expect(cookie).not.toMatch(/HttpOnly/i);
  expect(cookie).not.toMatch(/Max-Age|Expires/i);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
});

it("never overrides a language the reader picked", async () => {
  const res = await run(
    request("/product?lang=es", { ...NAVIGATION, cookie: `${LOCALE_COOKIE}=en-US` }),
  );
  expect(res.headers.get("set-cookie")).toBeNull();
});

it.each([
  ["a preload or an image", "/product?lang=es", {}],
  ["a bare address", "/product", NAVIGATION],
  ["a shop's page", "/s/blue-mantis?lang=es", NAVIGATION],
])("stores nothing for %s", async (_what, url, headers) => {
  expect((await run(request(url, headers))).headers.get("set-cookie")).toBeNull();
});

const servedFrom = (res: Response) => {
  const url = res.headers.get("x-middleware-rewrite");
  return url ? new URL(url).pathname + new URL(url).search : null;
};
const SPANISH_DEVICE = { "accept-language": "es-MX,es;q=0.9,en;q=0.5" };

it.each([
  ["/", "/es"],
  ["/pricing", "/es/pricing"],
  ["/product/waivers?x=1", "/es/product/waivers?x=1"],
  ["/switching/eve", "/es/switching/eve"],
])("serves a Spanish reader the Spanish copy of %s", async (url, copy) => {
  expect(servedFrom(await run(request(url, SPANISH_DEVICE)))).toBe(copy);
  expect(servedFrom(await run(request(url, { cookie: `${LOCALE_COOKIE}=es-ES` })))).toBe(copy);
  expect(servedFrom(await run(request(url)))).toBeNull();
});

it("lets the address ask for Spanish, and the reader's own pick outrank it", async () => {
  expect(servedFrom(await run(request("/about?lang=es")))).toBe("/es/about?lang=es");
  const picked = { ...SPANISH_DEVICE, cookie: `${LOCALE_COOKIE}=en-US` };
  expect(servedFrom(await run(request("/about?lang=es", picked)))).toBeNull();
});

it.each(["/status", "/water", "/find-your-booking", "/s/blue-mantis", "/sign-in", "/es/pricing"])(
  "leaves %s where it is for a Spanish reader",
  async (url) => {
    expect(servedFrom(await run(request(url, SPANISH_DEVICE)))).toBeNull();
  },
);

it("refuses a feature that does not exist before choosing a language for it", async () => {
  const res = await run(request("/product/kiosk", SPANISH_DEVICE));
  expect(servedFrom(res)).toBe("/_not-found");
});
