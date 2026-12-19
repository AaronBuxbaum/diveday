import { getShopById } from "@/db/shop-setup/shops";
import { staffCallbackRoute } from "@/features/platform/staff-callback-route";
import {
  consumeIntegrationOAuthState,
  exchangeQuickBooksCode,
  getShopIntegration,
  INTEGRATION_PROVIDER_REGISTRY,
  integrationCallbackUrl,
  quickBooksConfigFromEnvironment,
  recordShopIntegration,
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
    const context = await consumeIntegrationOAuthState(db, { state, provider: "quickbooks" });
    if (
      !context ||
      context.shopId !== session.user.shopId ||
      context.personId !== session.user.personId
    ) {
      return land("failed");
    }
    const shop = await getShopById(db, session.user.shopId);
    const realmId = url.searchParams.get("realmId")?.trim();
    if (!shop || shop.isDemo || !realmId || !/^\d{1,32}$/.test(realmId)) {
      return land("failed");
    }
    if (url.searchParams.get("error") || !url.searchParams.get("code")) {
      return land("failed");
    }
    const config = quickBooksConfigFromEnvironment();
    const appHost = publicAppUrl();
    if (!config || !appHost) return land("not-configured");
    const result = await exchangeQuickBooksCode({
      config,
      code: url.searchParams.get("code") as string,
      redirectUri: integrationCallbackUrl(appHost, "quickbooks"),
    });
    if (result.status !== "connected") return land("failed");
    try {
      const existing = await getShopIntegration(db, session.user.shopId, "quickbooks");
      await recordShopIntegration(db, {
        shopId: session.user.shopId,
        provider: "quickbooks",
        credentials: result.credentials,
        externalAccountId: realmId,
        externalLabel: `QuickBooks ${realmId}`,
        settings: {
          ...existing?.settings,
          environment: config.environment,
          eventTypes: [...INTEGRATION_PROVIDER_REGISTRY.quickbooks.eventTypes],
        },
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
