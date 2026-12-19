import { getShopById } from "@/db/shop-setup/shops";
import { staffCallbackRoute } from "@/features/platform/staff-callback-route";
import {
  consumeIntegrationOAuthState,
  exchangeShopifyCode,
  recordShopIntegration,
  shopifyConfigFromEnvironment,
} from "@/features/shop-setup/integrations";
import { publicAppUrl } from "@/lib/messages/notifications";

export const GET = staffCallbackRoute({
  allow: "manageShopSettings",
  refusal: "not-authorized",
  landing: ["settings", "integrations"],
  run: async ({ request, db, session, land }) => {
    const url = new URL(request.url);
    const state = url.searchParams.get("state");
    if (!state) return land("failed");
    const context = await consumeIntegrationOAuthState(db, { state, provider: "shopify" });
    if (
      !context ||
      context.shopId !== session.user.shopId ||
      context.personId !== session.user.personId ||
      !context.context.shopDomain
    ) {
      return land("failed");
    }

    const shop = await getShopById(db, session.user.shopId);
    if (!shop || shop.isDemo) return land("failed");
    if (url.searchParams.get("error") || !url.searchParams.get("code")) {
      return land("failed");
    }
    const config = shopifyConfigFromEnvironment();
    if (!config || !publicAppUrl()) return land("not-configured");
    const result = await exchangeShopifyCode({
      config,
      shopDomain: context.context.shopDomain,
      code: url.searchParams.get("code") as string,
    });
    if (result.status !== "connected") return land("failed");
    try {
      await recordShopIntegration(db, {
        shopId: session.user.shopId,
        provider: "shopify",
        credentials: result.credentials,
        externalAccountId: result.credentials.shopDomain,
        externalLabel: result.credentials.shopDomain,
        settings: { shopDomain: result.credentials.shopDomain, eventTypes: [] },
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "failed";
      return land(
        code === "encryption_key_unset" || code === "encryption_key_invalid"
          ? code.replaceAll("_", "-")
          : "failed",
      );
    }
    return land("connected");
  },
});
