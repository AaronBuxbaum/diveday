import { expect, it } from "vitest";
import { addressLocale } from "@/i18n/address-locale";
import { fileScopedShopContext } from "@/test/db";

fileScopedShopContext();

import "@/test/harness";
import sitemap from "./sitemap";

it("lists every page of DiveDay's own in both languages, each naming the other", async () => {
  const entries = await sitemap();
  const own = entries.filter((entry) => entry.alternates);
  const spanish = own.filter((entry) => new URL(entry.url).searchParams.get("lang") === "es");
  expect(spanish.length).toBeGreaterThan(10);
  expect(own).toHaveLength(spanish.length * 2);
  for (const entry of spanish) {
    const { pathname, searchParams, origin } = new URL(entry.url);
    expect(addressLocale(pathname, searchParams), entry.url).toBe("es-ES");
    const english = own.find((other) => other.url === entry.alternates?.languages?.en);
    expect(english?.alternates, entry.url).toEqual(entry.alternates);
    expect(entry.alternates?.languages?.es).toBe(entry.url);
    expect(new URL(english?.url ?? "", origin).pathname).toBe(pathname);
  }
});

it("gives a shop's pages one address in every language", async () => {
  const shops = (await sitemap()).filter((entry) => new URL(entry.url).pathname.startsWith("/s/"));
  for (const entry of shops) {
    expect(entry.alternates).toBeUndefined();
    expect(entry.url).not.toContain("lang=");
  }
});
