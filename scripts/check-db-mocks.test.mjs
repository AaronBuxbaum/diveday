import { describe, expect, it } from "vitest";
import {
  clientMockCount,
  compareClientMocks,
  compareDbMocks,
  dbMockCount,
} from "./check-db-mocks.mjs";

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

describe("clientMockCount", () => {
  it("counts a hand-written mock of @/db/client, and no other module", () => {
    expect(
      clientMockCount(
        'vi.mock("@/db/client", async () => ({}));\nvi.mock(\n  "@/db/client",\n);\nvi.mock("@/db/client-x");\nimport "@/test/harness";',
      ),
    ).toBe(2);
  });
});

describe("compareClientMocks", () => {
  it("refuses a mock of @/db/client in a file outside the list and names the harness", () => {
    const [refusal] = compareClientMocks({ "src/new.test.ts": 1 }, { "src/old.test.ts": 1 });
    expect(refusal).toContain("src/new.test.ts: 1 hand-written mocks of @/db/client, 0 allowed");
    expect(refusal).toContain("@/test/harness");
  });

  it("asks for a migrated file to be banked, and leaves a listed file alone", () => {
    expect(compareClientMocks({}, { "src/old.test.ts": 1 })[0]).toContain("bank it in this change");
    expect(compareClientMocks({ "src/old.test.ts": 1 }, { "src/old.test.ts": 1 })).toEqual([]);
  });
});
