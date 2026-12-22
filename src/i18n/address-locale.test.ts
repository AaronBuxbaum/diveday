import { describe, expect, it } from "vitest";
import { addressLocale, languageAlternates, localizedPath } from "./address-locale";

const at = (url: string) => {
  const { pathname, searchParams } = new URL(url, "https://diveday.test");
  return addressLocale(pathname, searchParams);
};

describe("addressLocale", () => {
  it.each([
    "/",
    "/product",
    "/product/manifest",
    "/pricing",
    "/about",
    "/switching",
    "/switching/eve",
    "/water",
    "/water/florida-keys",
    "/find-your-booking",
    "/terms",
    "/privacy",
  ])("reads Spanish from %s", (path) => {
    expect(at(`${path}?lang=es`)).toBe("es-ES");
    expect(at(path)).toBeNull();
  });

  it.each([
    "/s/blue-mantis?lang=es",
    "/s/blue-mantis/trips/1?lang=es",
    "/shop/blue-mantis?lang=es",
    "/ready/token?lang=es",
    "/sign-in?lang=es",
  ])("never decides the language of %s", (url) => {
    expect(at(url)).toBeNull();
  });

  it.each(["en", "fr", "es-ES", "ES", "", "constructor", "__proto__"])(
    "ignores a language it has no address for: %s",
    (lang) => {
      expect(at(`/product?lang=${lang}`)).toBeNull();
    },
  );
});

it("names every language's address, with the bare one for everyone else", () => {
  expect(languageAlternates("/product")).toEqual({
    en: "/product",
    es: "/product?lang=es",
    "x-default": "/product",
  });
  expect(localizedPath("/product", null)).toBe("/product");
  expect(localizedPath("/product", "en-US")).toBe("/product");
});
