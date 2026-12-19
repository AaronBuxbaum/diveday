import { describe, expect, it } from "vitest";
import {
  clientMockCount,
  compareClientMocks,
  compareDbMocks,
  compareHarnessModuleMocks,
  dbMockCount,
  harnessEagerImports,
  harnessModuleMockCount,
  scannedForClientMocks,
  scannedForHarnessModuleMocks,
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

describe("the harness-module-mocks list leaves the shared fakes alone", () => {
  it("reads every source file under src but the harness and the client navigation fake", () => {
    expect(scannedForHarnessModuleMocks("src/test/client-navigation.ts")).toBe(false);
    expect(scannedForHarnessModuleMocks("src/test/harness.ts")).toBe(false);
    expect(scannedForHarnessModuleMocks("src/test/client-navigation.test.tsx")).toBe(true);
    expect(scannedForHarnessModuleMocks("src/test/sneaky-fakes.ts")).toBe(true);
    expect(scannedForHarnessModuleMocks("src/app/x/page.test.tsx")).toBe(true);
  });

  it("names the client navigation fake when it refuses a new mock", () => {
    const [refusal] = compareHarnessModuleMocks({ "src/new.test.tsx": 1 }, {});
    expect(refusal).toContain("@/test/client-navigation");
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

describe("harnessModuleMockCount", () => {
  it("counts a hand-written mock of each module the harness fakes, and no other", () => {
    expect(
      harnessModuleMockCount(
        'vi.mock("next/navigation", () => ({}));\nvi.mock("next/cache");\nvi.doMock(\n  "next/headers",\n);\nvi.mock("@/features/accounts/session");\nvi.mock("@/db/accounts/auth");\nvi.mock("next/server");\nvi.mock("next/image");\nvi.mock("@/db/accounts/authz");\nvi.mock("@/db/client");\nimport "@/test/harness";',
      ),
    ).toBe(6);
  });

  it("counts a relative path that lands on the session or the auth module", () => {
    expect(
      harnessModuleMockCount(
        'vi.mock("./session");\nvi.mock("../../db/accounts/auth.ts");',
        "src/features/accounts/x.test.ts",
      ),
    ).toBe(2);
    expect(harnessModuleMockCount('vi.mock("./auth");', "src/db/accounts/x.test.ts")).toBe(1);
  });

  it("counts the vi.mock(import(...)) form", () => {
    expect(
      harnessModuleMockCount(
        'vi.mock(import("next/navigation"), async () => ({}));\nvi.doMock(import("../features/accounts/session"));',
        "src/app/x.test.ts",
      ),
    ).toBe(2);
  });

  it("over-counts a path ending in a harness module rather than miss one", () => {
    expect(
      harnessModuleMockCount(
        'vi.mock("next/navigation.js");\nvi.mock("~/features/accounts/session");\nvi.mock("@/db/accounts/auth/index");\n// vi.mock("next/cache")',
      ),
    ).toBe(4);
  });
});

describe("compareHarnessModuleMocks", () => {
  it("refuses a hand-written fake in a file outside the list and names the harness", () => {
    const helper = "src/test/sneaky-navigation.ts";
    const [refusal] = compareHarnessModuleMocks({ [helper]: 1 }, { "src/old.test.ts": 2 });
    expect(refusal).toContain(
      `${helper}: 1 hand-written mocks of a module the harness fakes, 0 allowed`,
    );
    expect(refusal).toContain("@/test/harness");
  });

  it("refuses a rise in a listed file, asks for a fall to be banked, and leaves an equal count alone", () => {
    expect(
      compareHarnessModuleMocks({ "src/old.test.ts": 3 }, { "src/old.test.ts": 2 })[0],
    ).toContain("3 hand-written mocks of a module the harness fakes, 2 allowed");
    expect(
      compareHarnessModuleMocks({ "src/old.test.ts": 1 }, { "src/old.test.ts": 2 })[0],
    ).toContain("bank it in this change");
    expect(compareHarnessModuleMocks({ "src/old.test.ts": 2 }, { "src/old.test.ts": 2 })).toEqual(
      [],
    );
  });
});

describe("harnessEagerImports", () => {
  it("lets the harness import the runner and its request state, and any type", () => {
    expect(
      harnessEagerImports(
        'import { beforeEach, vi } from "vitest";\nimport type { AppDb } from "@/db/client";\nimport type {\n  DiveDaySession,\n} from "@/db/accounts/auth";\nimport { request } from "./harness-state";\nimport { cookieJar } from "./next-headers";\nexport { NotFound } from "./harness-state";\nexport type { AppDb } from "@/db/client";\nexport async function getDb() {\n  return (await import("@/db/client")).getDb();\n}\nvi.mock("@/db/client", async () => ({\n  ...(await import("./db")),\n}));',
      ),
    ).toEqual([]);
  });

  it("refuses a value import of the database, the session or the seed at the top level", () => {
    const refusals = harnessEagerImports(
      'import { and } from "drizzle-orm";\nimport {\n  type TestShop,\n  theFileContext,\n} from "./db";\nimport { auth } from "@/db/accounts/auth";\nimport * as authz from "@/db/accounts/authz";\nimport "@/db/client";',
    );
    expect(refusals).toHaveLength(5);
    expect(refusals[1]).toContain("imports ./db at its top level");
    expect(refusals[4]).toContain("imports @/db/client at its top level");
  });

  it("refuses a re-export, whole or named, of anything it may not import", () => {
    const refusals = harnessEagerImports(
      'export * from "./db";\nexport { getDb } from "@/db/client";\nexport {\n  auth,\n} from "@/db/accounts/auth";',
    );
    expect(refusals).toHaveLength(3);
    expect(refusals[0]).toContain("imports ./db at its top level");
    expect(refusals[1]).toContain("imports @/db/client at its top level");
    expect(refusals[2]).toContain("imports @/db/accounts/auth at its top level");
  });

  it("refuses a dynamic import that runs at the top level, awaited or not", () => {
    const refusals = harnessEagerImports(
      'const { getDb } = await import("@/db/client");\nawait import("./db");\nexport const seed = import(`@/db/seed/cast`);',
    );
    expect(refusals).toHaveLength(3);
    expect(refusals[0]).toContain("imports @/db/client at its top level");
    expect(refusals[1]).toContain("imports ./db at its top level");
    expect(refusals[2]).toContain("imports @/db/seed/cast at its top level");
  });

  it("refuses a require, in the import-equals form or any other", () => {
    const refusals = harnessEagerImports(
      'import db = require("./db");\nconst client = require("@/db/client");',
    );
    expect(refusals).toHaveLength(2);
    expect(refusals[0]).toContain("imports ./db at its top level");
    expect(refusals[1]).toContain("imports @/db/client at its top level");
  });

  it("holds the fake gate to the runner and the request state alone", () => {
    const file = "src/test/fake-session.ts";
    expect(
      harnessEagerImports(
        'import { vi } from "vitest";\nimport type { Role } from "@/lib/accounts/authz";\nimport { request } from "./harness-state";',
        file,
      ),
    ).toEqual([]);
    const [refusal] = harnessEagerImports('import { cookieJar } from "./next-headers";', file);
    expect(refusal).toContain(`${file}: imports ./next-headers at its top level`);
  });

  it("holds the client hooks fake to the runner alone", () => {
    const file = "src/test/client-navigation.ts";
    expect(harnessEagerImports('import { beforeEach, expect, vi } from "vitest";', file)).toEqual(
      [],
    );
    const [refusal] = harnessEagerImports('import { request } from "./harness-state";', file);
    expect(refusal).toContain(`${file}: imports ./harness-state at its top level`);
  });
});

describe("the fake sign-in API", () => {
  it("is held to the runner and the request state alone", () => {
    const file = "src/test/fake-sign-in.ts";
    expect(
      harnessEagerImports(
        'import { beforeEach, vi } from "vitest";\nimport { request } from "./harness-state";',
        file,
      ),
    ).toEqual([]);
    const [refusal] = harnessEagerImports('import { getAuth } from "@/db/accounts/auth";', file);
    expect(refusal).toContain(`${file}: imports @/db/accounts/auth at its top level`);
  });

  it("owns its mock of the auth module, and its test file is still read", () => {
    expect(scannedForHarnessModuleMocks("src/test/fake-sign-in.ts")).toBe(false);
    expect(scannedForHarnessModuleMocks("src/test/fake-sign-in.test.ts")).toBe(true);
    expect(scannedForHarnessModuleMocks("src/test/fake-sign-ins.ts")).toBe(true);
  });
});

describe("the fake rate limiter and caller address", () => {
  it("are held to the runner alone, and own their mocks", () => {
    for (const file of ["src/test/fake-rate-limit.ts", "src/test/fake-request-ip.ts"]) {
      expect(harnessEagerImports('import { beforeEach, vi } from "vitest";', file)).toEqual([]);
      expect(
        harnessEagerImports('import type { clientIp } from "@/lib/platform/request-ip";', file),
      ).toEqual([]);
      const [refusal] = harnessEagerImports(
        'import { checkRateLimit } from "@/lib/platform/rate-limit";',
        file,
      );
      expect(refusal).toContain(`${file}: imports @/lib/platform/rate-limit at its top level`);
      const [typeofImport] = harnessEagerImports(
        'const real = typeof import("@/lib/platform/rate-limit");',
        file,
      );
      expect(typeofImport).toContain("at its top level");
      expect(scannedForHarnessModuleMocks(file)).toBe(false);
    }
  });

  it("counts a hand-written mock of either module, by alias or relative path", () => {
    const rate = 'vi.mock("@/lib/platform/rate-limit", () => ({}));';
    const ip = 'vi.mock("../platform/request-ip", () => ({}));';
    expect(harnessModuleMockCount(`${rate}\n${ip}`, "src/lib/x/y.test.ts")).toBe(2);
    expect(harnessModuleMockCount(rate, "src/app/x.test.ts")).toBe(1);
  });
});

describe("the fake analytics", () => {
  it("is held to the runner alone, and owns its mock", () => {
    const file = "src/test/fake-analytics.ts";
    expect(harnessEagerImports('import { beforeEach, vi } from "vitest";', file)).toEqual([]);
    expect(
      harnessEagerImports('import type * as Analytics from "@/lib/platform/analytics";', file),
    ).toEqual([]);
    const [refusal] = harnessEagerImports(
      'import { trackEvent } from "@/lib/platform/analytics";',
      file,
    );
    expect(refusal).toContain(`${file}: imports @/lib/platform/analytics at its top level`);
    expect(scannedForHarnessModuleMocks(file)).toBe(false);
  });

  it("counts a hand-written mock of the module, by alias or relative path", () => {
    const alias = 'vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));';
    const relative = 'vi.mock("../platform/analytics", () => ({}));';
    expect(harnessModuleMockCount(alias, "src/app/x.test.ts")).toBe(1);
    expect(harnessModuleMockCount(`${alias}\n${relative}`, "src/lib/x/y.test.ts")).toBe(2);
  });
});

describe("the fake request locale", () => {
  it("is held to the runner alone, and owns its mock", () => {
    const file = "src/test/fake-i18n-request.ts";
    expect(harnessEagerImports('import { beforeEach, vi } from "vitest";', file)).toEqual([]);
    expect(harnessEagerImports('import type * as Request from "@/i18n/request";', file)).toEqual(
      [],
    );
    const [refusal] = harnessEagerImports(
      'import { diverTranslator } from "@/i18n/messages";',
      file,
    );
    expect(refusal).toContain(`${file}: imports @/i18n/messages at its top level`);
    expect(scannedForHarnessModuleMocks(file)).toBe(false);
  });

  it("counts a hand-written mock of the module, by alias or relative path", () => {
    const alias = 'vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn() }));';
    const relative = 'vi.mock("../../i18n/request", () => ({}));';
    expect(harnessModuleMockCount(alias, "src/app/x.test.ts")).toBe(1);
    expect(harnessModuleMockCount(`${alias}\n${relative}`, "src/lib/x/y.test.ts")).toBe(2);
  });
});

describe("a throwing factory", () => {
  const file = "src/x.test.ts";

  it("is a trap, not a stand-in, and is not counted", () => {
    const trap = 'vi.mock("next/server", () => {\n  throw new Error("no");\n});';
    expect(harnessModuleMockCount(trap, file)).toBe(0);
    expect(
      harnessModuleMockCount(
        'vi.mock("next/server", async () => { throw new Error("no"); });',
        file,
      ),
    ).toBe(0);
    expect(
      harnessModuleMockCount(
        'vi.mock(import("next/server"), () => {\n throw new Error("no");\n});',
        file,
      ),
    ).toBe(0);
  });

  it("still counts a stand-in factory", () => {
    expect(
      harnessModuleMockCount('vi.mock("next/server", () => ({ after: vi.fn() }));', file),
    ).toBe(1);
    expect(
      harnessModuleMockCount(
        'vi.mock("next/server", () => {\n  return { after: vi.fn() };\n});',
        file,
      ),
    ).toBe(1);
    expect(harnessModuleMockCount('vi.mock("next/server");', file)).toBe(1);
  });

  it("still counts a factory that throws only after other statements", () => {
    const late =
      'vi.mock("next/server", () => {\n  const after = vi.fn();\n  if (!after) throw new Error("no");\n  return { after };\n});';
    expect(harnessModuleMockCount(late, file)).toBe(1);
  });
});

describe("the fake next/server", () => {
  it("is held to the runner alone, and owns its mock", () => {
    const file = "src/test/fake-next-server.ts";
    expect(harnessEagerImports('import { beforeEach, vi } from "vitest";', file)).toEqual([]);
    expect(harnessEagerImports('import type * as Server from "next/server";', file)).toEqual([]);
    const [refusal] = harnessEagerImports('import { NextResponse } from "next/server";', file);
    expect(refusal).toContain(`${file}: imports next/server at its top level`);
    expect(scannedForHarnessModuleMocks(file)).toBe(false);
  });

  it("counts a hand-written mock of the module, whole or over the real one", () => {
    const whole = 'vi.mock("next/server", () => ({ after: vi.fn() }));';
    const spread =
      'vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal()), after: vi.fn() }));';
    expect(harnessModuleMockCount(whole, "src/app/x.test.ts")).toBe(1);
    expect(harnessModuleMockCount(`${whole}\n${spread}`, "src/lib/x/y.test.ts")).toBe(2);
  });
});

describe("the fake Sentry", () => {
  it("is held to the runner alone, and owns its mock", () => {
    const file = "src/test/fake-sentry.ts";
    expect(harnessEagerImports('import { beforeEach, vi } from "vitest";', file)).toEqual([]);
    expect(harnessEagerImports('import type * as Sentry from "@sentry/nextjs";', file)).toEqual([]);
    const [refusal] = harnessEagerImports('import * as Sentry from "@sentry/nextjs";', file);
    expect(refusal).toContain(`${file}: imports @sentry/nextjs at its top level`);
    expect(scannedForHarnessModuleMocks(file)).toBe(false);
  });

  it("counts a hoisted mock of the SDK or the DSN module, not a per-case doMock", () => {
    const hoisted =
      'vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));\nvi.mock("@/features/platform/sentry-dsn", () => ({ SENTRY_DSN: "x" }));';
    expect(harnessModuleMockCount(hoisted, "src/app/x.test.ts")).toBe(2);
    expect(
      harnessModuleMockCount(
        'vi.mock("./sentry-dsn", () => ({}));',
        "src/features/platform/x.test.ts",
      ),
    ).toBe(1);
    const perCase =
      'vi.doMock("@sentry/nextjs", () => fake);\nvi.doMock("./sentry-dsn", () => ({ SENTRY_DSN: dsn }));';
    expect(harnessModuleMockCount(perCase, "src/features/platform/x.test.ts")).toBe(0);
    expect(
      harnessModuleMockCount('vi.doMock("next/server", () => ({}));', "src/app/x.test.ts"),
    ).toBe(1);
  });
});

describe("scannedForHarnessModuleMocks", () => {
  it("lets the harness and the fake gate own their mocks, and reads every other source file", () => {
    expect(scannedForHarnessModuleMocks("src/test/harness.ts")).toBe(false);
    expect(scannedForHarnessModuleMocks("src/test/fake-session.ts")).toBe(false);
    expect(scannedForHarnessModuleMocks("src/test/fake-session.test.ts")).toBe(true);
    expect(scannedForHarnessModuleMocks("src/test/fake-sessions.ts")).toBe(true);
    expect(scannedForHarnessModuleMocks("src/app/x/page.test.tsx")).toBe(true);
  });
});
