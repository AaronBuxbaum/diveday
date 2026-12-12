import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

describe("digestBlindSession", () => {
  it.each(["listSessions", "revokeSession", "revokeSessions", "revokeOtherSessions"])(
    "refuses auth.api.%s anywhere in src",
    (name) => {
      const source = `export const go = (auth) => auth.api.${name}({ headers: new Headers() });\n`;
      expect(
        refusals(
          { "src/app/shop/[shopSlug]/settings/actions.ts": source, "src/db/accounts/x.ts": source },
          "digestBlindSession",
        ),
      ).toEqual(["src/app/shop/[shopSlug]/settings/actions.ts:1", "src/db/accounts/x.ts:1"]);
    },
  );

  it("leaves the paths the handler refuses, a longer name and tests alone", () => {
    expect(
      refusals(
        {
          "src/db/accounts/auth.ts":
            'export const paths = ["/list-sessions", "/revoke-session"];\n',
          "src/db/accounts/y.ts": "export const listSessionsForAudit = 1;\n",
          "src/db/accounts/auth.test.ts": "export const go = (auth) => auth.api.listSessions();\n",
        },
        "digestBlindSession",
      ),
    ).toEqual([]);
  });
});
