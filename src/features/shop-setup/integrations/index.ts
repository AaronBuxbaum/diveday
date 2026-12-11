/**
 * Provider registry and connection contract for shop-owned integrations.
 *
 * Routes and settings import this file only. Provider modules can change their
 * API details without turning every future connection surface into a custom
 * set of database, OAuth, and retry rules.
 */

export { dispatchIntegrationsAfterResponse } from "./dispatch-on-write";
export {
  dispatchDueIntegrationDeliveries,
  INTEGRATIONS_CRON_BUDGET_MS,
  INTEGRATIONS_CRON_CRONTAB,
} from "./dispatcher";
export {
  exchangeQuickBooksCode,
  quickBooksAuthorizationUrl,
  quickBooksConfigFromEnvironment,
} from "./quickbooks";
export { INTEGRATION_PROVIDER_REGISTRY } from "./registry";
export {
  exchangeShopifyCode,
  normalizeShopifyDomain,
  shopifyAuthorizationUrl,
  shopifyConfigFromEnvironment,
  syncShopifyCatalog,
} from "./shopify";
export {
  consumeIntegrationOAuthState,
  createIntegrationOAuthState,
  disconnectShopIntegration,
  editShopIntegrationSettings,
  getShopIntegration,
  readIntegrationCredentials,
  recordShopIntegration,
} from "./store";
export {
  normalizeZapierEventTypes,
  normalizeZapierWebhookUrl,
  sendZapierTest,
} from "./zapier";

import type { IntegrationProvider } from "@/db/schema";

export function integrationCallbackUrl(appHost: string, provider: IntegrationProvider): string {
  return new URL(`/api/integrations/${provider}/callback`, `${appHost}/`).toString();
}

export { getIntegrationSettingsPage, INTEGRATION_SETTINGS_GATE } from "./settings-page.store";
export {
  exchangeSquareCode,
  squareAuthorizationUrl,
  squareConfigFromEnvironment,
} from "./square-api";
export type { SquareReceiptResult } from "./square-store";
export {
  chooseSquareLocation,
  getSquareReceiptState,
  linkSquareReceipt,
  releaseSquareReceipt,
  squareLocationsForShop,
} from "./square-store";
