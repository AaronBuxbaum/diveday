import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/orders/actions.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "integrationDrain");

describe("integrationDrain", () => {
  it.each([
    [
      "the drain in an action",
      'import { dispatchDueIntegrationDeliveries } from "@/features/shop-setup/integrations";',
    ],
    [
      "one provider's delivery",
      'import { deliverZapierEvent } from "@/features/shop-setup/integrations/zapier";',
    ],
    [
      "a re-export",
      'export { deliverQuickBooksEvent } from "@/features/shop-setup/integrations/quickbooks";',
    ],
    [
      "a namespace read",
      'import * as integrations from "@/features/shop-setup/integrations";\nawait integrations.dispatchDueIntegrationDeliveries(db, {});',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names the after-response door in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'import { deliverZapierEvent } from "@/features/shop-setup/integrations/zapier";\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "integrationDrain");
    expect(refusal?.message).toMatch(/dispatchIntegrationsAfterResponse/);
  });

  it("leaves the after-response door alone", () => {
    expect(
      lint(
        'import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";',
      ),
    ).toEqual([]);
  });

  it.each([
    "src/features/shop-setup/integrations/dispatch-on-write.ts",
    "src/features/shop-setup/integrations/index.ts",
    "src/app/api/cron/integrations/route.ts",
    "src/app/shop/[shopSlug]/orders/actions.test.ts",
  ])("leaves %s alone", (file) => {
    expect(lint('import { dispatchDueIntegrationDeliveries } from "./dispatcher";', file)).toEqual(
      [],
    );
  });
});
