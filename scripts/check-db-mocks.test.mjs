import { describe, expect, it } from "vitest";
import { compareDbMocks, dbMockCount } from "./check-db-mocks.mjs";

describe("dbMockCount", () => {
  it("counts a mock of any @/db module, hoisted or not", () => {
    expect(
      dbMockCount(
        "vi.mock(\"@/db/client\", () => ({}));\nvi.doMock('@/db/messages/notifications');\nvi.mock(`@/db`);",
      ),
    ).toBe(3);
  });

  it("leaves the framework edge, a test helper and a mention in prose alone", () => {
    expect(
      dbMockCount(
        'vi.mock("next/navigation");\nvi.mock("@/test/fakes");\nvi.mock("@/features/accounts/session");\nconst note = "mock @/db here";',
      ),
    ).toBe(0);
  });
});

describe("dbMockCount by a relative path", () => {
  it("counts a relative mock that lands inside src/db", () => {
    expect(
      dbMockCount(
        'vi.mock("./push-subscriptions");\nvi.mock("../money/stripe-providers", () => ({}));',
        "src/db/messages/missing-diver-found.test.ts",
      ),
    ).toBe(2);
  });

  it("leaves a relative mock that climbs out of src/db alone", () => {
    expect(dbMockCount('vi.mock("../../lib/platform/env");', "src/db/messages/x.test.ts")).toBe(0);
  });
});

describe("compareDbMocks", () => {
  it("refuses a new mock and names the real-database fix", () => {
    const [refusal] = compareDbMocks(19, 18);
    expect(refusal).toContain("19 mocks of @/db in its tests, 18 allowed");
    expect(refusal).toContain("fileScopedShopContext");
  });

  it("asks for a removed mock to be banked, and leaves an unchanged count alone", () => {
    expect(compareDbMocks(17, 18)[0]).toContain("bank it in this change");
    expect(compareDbMocks(18, 18)).toEqual([]);
  });
});
