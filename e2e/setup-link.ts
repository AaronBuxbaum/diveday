import type { Page } from "@playwright/test";
import { factValue } from "./fact-values";
import { seedFacts } from "./shop-facts";

/**
 * A fresh, open setup link's path (`/onboard?setup=<token>`), minted through
 * the `setupLink` fact (`/api/test/shop`, ADR 20261009-single-use-setup-links). A link
 * opens one shop, so a spec that onboards mints one per shop, the way each
 * set-up request gets its own; a spec about the public door goes to
 * `/onboard` bare.
 *
 * Minted on the page's own request context, which carries the harness's
 * bearer header like every other test-route call.
 */
export async function mintOnboardFormPath(
  page: Page,
  options: { headers?: Record<string, string> } = {},
): Promise<string> {
  return factValue(await seedFacts(page.request, ["setupLink"], options), "setupLink").path;
}
