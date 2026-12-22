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
  expect(cookie).toMatch(/HttpOnly/i);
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
