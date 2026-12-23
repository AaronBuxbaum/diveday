import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { shopIntegrations, shops } from "@/db/schema/index";
import { resolveSecretKey, sealSecret } from "@/lib/platform/secret-box";
import { fileScopedShopContext } from "@/test/db";
import { syncShopifyCatalog } from "./shopify";
import { getShopIntegration, readIntegrationCredentials, recordShopIntegration } from "./store";

const ctx = fileScopedShopContext();
const config = { clientId: "client", clientSecret: "secret", apiVersion: "2026-07" };

async function connectedShopify() {
  await recordShopIntegration(ctx.db, {
    shopId: ctx.shop.id,
    provider: "shopify",
    credentials: { accessToken: "token", shopDomain: "reef.myshopify.com" },
  });
}

async function credentialsSealedAs(value: unknown) {
  await connectedShopify();
  const key = resolveSecretKey(undefined);
  if (typeof key === "string") throw new Error("expected a sealing key");
  const connected = await getShopIntegration(ctx.db, ctx.shop.id, "shopify");
  if (!connected) throw new Error("expected the integration");
  await ctx.db
    .update(shopIntegrations)
    .set({ credentialsSealed: sealSecret(JSON.stringify(value), key) })
    .where(eq(shopIntegrations.id, connected.id));
  const row = await getShopIntegration(ctx.db, ctx.shop.id, "shopify");
  if (!row) throw new Error("expected the integration");
  return readIntegrationCredentials(row);
}

it("keeps the text and numbers of a sealed credential and drops the rest", async () => {
  expect(
    await credentialsSealedAs({ accessToken: "token", expiresAt: 12, scope: null, extra: {} }),
  ).toEqual({ status: "ok", credentials: { accessToken: "token", expiresAt: 12 } });
});

it.each([null, "token", 7, [["accessToken", "token"]]])(
  "refuses a sealed credential that is %j",
  async (value) => {
    expect(await credentialsSealedAs(value)).toEqual({ status: "invalid_credentials" });
  },
);

it.each([
  ["errors as words", { errors: "Not allowed", data: { productSet: { product: { id: "p" } } } }],
  ["errors as a list", { errors: [{}], data: { productSet: { product: { id: "p" } } } }],
  ["no data", { data: "none" }],
  ["a list", []],
  ["nothing", null],
])("counts a Shopify answer with %s as failed", async (_name, body) => {
  await connectedShopify();
  await ctx.db
    .update(shops)
    .set({
      rentalItems: ["bcd"],
      rentalPricing: { setCents: null, nitroxCents: null, perItemCents: { bcd: 1000 } },
    })
    .where(eq(shops.id, ctx.shop.id));
  const result = await syncShopifyCatalog(ctx.db, ctx.shop.id, config, async () =>
    Response.json(body),
  );
  expect(result).toMatchObject({ synced: 0, firstError: "shopify_graphql_error" });
});
