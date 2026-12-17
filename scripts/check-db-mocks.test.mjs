import { describe, expect, it } from "vitest";
import {
  clientMockCount,
  compareClientMocks,
  compareDbMocks,
  dbMockCount,
  scannedForClientMocks,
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

describe("clientMockCount by the forms that dodged the list", () => {
  it("counts a relative path that lands on src/db/client", () => {
    expect(
      clientMockCount(
        'vi.mock("../db/client", () => ({}));\nvi.doMock("../../db/client.ts");',
        "src/features/x.test.ts",
      ),
    ).toBe(1);
    expect(clientMockCount('vi.mock("./client");', "src/db/accounts/../x.test.ts")).toBe(1);
  });

  it("counts the vi.mock(import(...)) form, by alias and by a relative path", () => {
    expect(
      clientMockCount(
        'vi.mock(import("@/db/client"), async () => ({}));\nvi.doMock(\n  import("../db/client"),\n);',
        "src/app/x.test.ts",
      ),
    ).toBe(2);
  });

  it("over-counts any path ending in db/client rather than miss one", () => {
    expect(clientMockCount('vi.mock("~/db/client");\nvi.mock("@/db/client/index");')).toBe(2);
  });
});

describe("the db-client-mocks list covers helper files", () => {
  it("reads every source file under src but the harness, not only tests", () => {
    expect(scannedForClientMocks("src/test/sneaky-fakes.ts")).toBe(true);
    expect(scannedForClientMocks("src/app/x/_components/fixtures.tsx")).toBe(true);
    expect(scannedForClientMocks("src/app/x/page.test.tsx")).toBe(true);
    expect(scannedForClientMocks("src/test/harness.ts")).toBe(false);
    expect(scannedForClientMocks("src/i18n/locales/en-US/diver.json")).toBe(false);
  });

  it("refuses a fake placed in a helper that is not a test file", () => {
    const helper = "src/test/sneaky-fakes.ts";
    const count = clientMockCount('vi.mock("@/db/client", () => ({ getDb: vi.fn() }));', helper);
    const [refusal] = compareClientMocks({ [helper]: count }, {});
    expect(refusal).toContain(`${helper}: 1 hand-written mocks of @/db/client, 0 allowed`);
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
