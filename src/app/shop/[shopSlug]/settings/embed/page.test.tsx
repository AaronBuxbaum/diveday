import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { shops } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

// Same reasoning as src/app/api/offline-manifests/sync/route.test.ts: a bare
// mock avoids ever loading the real better-auth module outside Next's bundler.
// `requestLocale` reads `next/headers`' `headers()`, which only resolves inside a real Next request
// scope — absent here since the page is invoked directly.

import { signInAsPerson } from "@/test/harness";
import { EmbedGenerator } from "./EmbedGenerator";
import EmbedSettingsPage from "./page";

async function seededContext() {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  // A *real* seeded person, not a placeholder id: the page re-checks the settings gate against live
  // roles now (`canPerson(…, "manageShopSettings")`), which reads `people` by this id.
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  return { db, shop, personId };
}

/** Depth-first walk of a returned React element tree, collecting every
 * element whose `type` matches `component` — this reads the exact props
 * `EmbedSettingsPage` builds (the raw `snippet` string) without going through
 * HTML serialization, which would otherwise entity-escape the `&` separators
 * in the UTM query string and make substring assertions fragile. */
function findElements<P>(
  node: unknown,
  component: unknown,
  found: ReactElement<P>[] = [],
): ReactElement<P>[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, component, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as ReactElement<P & { children?: unknown }>;
    if (element.type === component) found.push(element as unknown as ReactElement<P>);
    findElements(element.props?.children, component, found);
  }
  return found;
}

describe("EmbedSettingsPage", () => {
  it("hands the generator the origin, the shop, its departures and every word", async () => {
    const { shop, personId } = await seededContext();
    await signInAsPerson(personId, { claims: { roles: ["owner"] } });
    const previousAppHost = process.env.APP_HOST;
    process.env.APP_HOST = "http://localhost:3000";
    try {
      const element = await EmbedSettingsPage({ params: Promise.resolve({ shopSlug: shop.slug }) });
      const [generator] = findElements<{
        origin: string;
        shopSlug: string;
        kinds: readonly string[];
        trips: { id: string; label: string }[];
        copy: { kinds: Record<string, string>; code: string };
      }>(element, EmbedGenerator);
      expect(generator).toBeDefined();
      expect(generator?.props.origin).toBe("http://localhost:3000");
      expect(generator?.props.shopSlug).toBe(shop.slug);
      // The seeded shop has departures to pin a widget to.
      expect(generator?.props.trips.length).toBeGreaterThan(0);
      // Nine kinds, each with a name (ADR 20260901-diveday-reimagined, 13d),
      // and the demo shop has reviews on, so the reviews widget is offered.
      expect(Object.keys(generator?.props.copy.kinds ?? {})).toHaveLength(9);
      expect(generator?.props.kinds).toContain("reviews");
      expect(generator?.props.kinds).toContain("partner");
      expect(generator?.props.copy.code).toBe("Embed code");
    } finally {
      process.env.APP_HOST = previousAppHost;
    }
  });

  it("offers no partner link while partner links are off", async () => {
    const { db, shop, personId } = await seededContext();
    await db.update(shops).set({ partnerLinksEnabled: false }).where(eq(shops.id, shop.id));
    await signInAsPerson(personId, { claims: { roles: ["owner"] } });
    const previousAppHost = process.env.APP_HOST;
    process.env.APP_HOST = "http://localhost:3000";
    try {
      const element = await EmbedSettingsPage({ params: Promise.resolve({ shopSlug: shop.slug }) });
      const [generator] = findElements<{ kinds: readonly string[] }>(element, EmbedGenerator);
      expect(generator?.props.kinds).not.toContain("partner");
      expect(generator?.props.kinds).toContain("calendar");
    } finally {
      process.env.APP_HOST = previousAppHost;
    }
  });
});
