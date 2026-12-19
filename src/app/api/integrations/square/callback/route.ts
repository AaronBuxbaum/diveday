import { getShopById } from "@/db/shop-setup/shops";
import { staffCallbackRoute } from "@/features/platform/staff-callback-route";
import {
  consumeIntegrationOAuthState,
  exchangeSquareCode,
  integrationCallbackUrl,
  recordShopIntegration,
  squareConfigFromEnvironment,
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
    const context = await consumeIntegrationOAuthState(db, { state, provider: "square" });
    const config = squareConfigFromEnvironment();
    const appHost = publicAppUrl();
    if (
      !context ||
      context.shopId !== session.user.shopId ||
      context.personId !== session.user.personId ||
      context.context.environment !== config?.environment
    )
      return land("failed");
    const shop = await getShopById(db, session.user.shopId);
    const code = url.searchParams.get("code");
    if (!shop || shop.isDemo || !code || code.length > 191 || url.searchParams.has("error"))
      return land("failed");
    if (!config || !appHost) return land("not-configured");
    const credentials = await exchangeSquareCode({
      config,
      code,
      redirectUri: integrationCallbackUrl(appHost, "square"),
    });
    if (!credentials) return land("failed");
    try {
      // Reconnecting requires choosing a location again. Never retain a location from another merchant.
      await recordShopIntegration(db, {
        shopId: shop.id,
        provider: "square",
        credentials,
        externalAccountId: credentials.merchantId,
        externalLabel: "Square",
        settings: { environment: config.environment, eventTypes: [] },
      });
    } catch {
      return land("failed");
    }
    return land("connected");
  },
});
