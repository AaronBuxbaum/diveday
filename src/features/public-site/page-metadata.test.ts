import { expect, it } from "vitest";
import { generateMetadata as product } from "@/app/(marketing)/product/page";
import { generateMetadata as terms } from "@/app/(marketing)/terms/page";
import { ADDRESS_LOCALE_HEADER } from "@/i18n/address-locale";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { requestLocale } from "@/i18n/request";
import { requestWith } from "@/test/harness";

const SPANISH = { [ADDRESS_LOCALE_HEADER]: "es-ES" };
const PAIR = { en: "/product", es: "/product?lang=es", "x-default": "/product" };

it("gives the Spanish address Spanish words and its own canonical", async () => {
  requestWith({ headers: SPANISH });
  const metadata = await product();
  expect(metadata.title).toBe("Funciones de DiveDay para tu centro de buceo");
  expect(metadata.alternates).toEqual({ canonical: "/product?lang=es", languages: PAIR });
  expect(metadata.openGraph).toMatchObject({ url: "/product?lang=es", siteName: "DiveDay" });
});

it("shows a Spanish device Spanish words on the bare address, which stays the English page's", async () => {
  requestWith({ headers: { "accept-language": "es-MX,es;q=0.9" } });
  const metadata = await product();
  expect(metadata.title).toMatch(/centro de buceo/);
  expect(metadata.alternates).toEqual({ canonical: "/product", languages: PAIR });
});

it("answers a crawler that names no language in English", async () => {
  expect((await product()).title).toBe("Dive shop software features — DiveDay");
});

it("keeps a page with no picture on the small card", async () => {
  const metadata = await terms();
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
