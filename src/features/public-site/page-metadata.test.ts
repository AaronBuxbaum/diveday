import { expect, it } from "vitest";
import { productMetadata } from "@/app/(marketing)/product/ProductPage";
import { termsMetadata } from "@/app/(marketing)/terms/TermsPage";
import { ADDRESS_LOCALE_HEADER } from "@/i18n/address-locale";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { requestLocale } from "@/i18n/request";
import { requestWith } from "@/test/harness";

const SPANISH = { [ADDRESS_LOCALE_HEADER]: "es-ES" };
const PAIR = { en: "/product", es: "/product?lang=es", "x-default": "/product" };

it("gives the Spanish page Spanish words and its own canonical", () => {
  const metadata = productMetadata("es-ES");
  expect(metadata.title).toBe("Funciones de DiveDay para tu centro de buceo");
  expect(metadata.alternates).toEqual({ canonical: "/product?lang=es", languages: PAIR });
  expect(metadata.openGraph).toMatchObject({ url: "/product?lang=es", siteName: "DiveDay" });
});

it("keeps the bare address the English page's", () => {
  const metadata = productMetadata("en-US");
  expect(metadata.title).toBe("Dive shop software features — DiveDay");
  expect(metadata.alternates).toEqual({ canonical: "/product", languages: PAIR });
});

it("keeps a page with no picture on the small card", () => {
  const metadata = termsMetadata("en-US");
  expect(metadata.twitter).toMatchObject({ card: "summary", title: "Terms of use" });
  expect(metadata.openGraph).not.toHaveProperty("images");
});

it("reads the address before the device, and the reader's own pick before either", async () => {
  const headers = { ...SPANISH, "accept-language": "en-US" };
  requestWith({ headers });
  expect(await requestLocale()).toBe("es-ES");
  requestWith({ headers, cookies: { [LOCALE_COOKIE]: "en-US" } });
  expect(await requestLocale()).toBe("en-US");
});
