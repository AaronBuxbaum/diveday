import type * as tables from "../accounts";
import type { TableFactsOf } from "./table-facts";

export const accountsFacts = {
  accountSignInChallenges: {
    retention: "window",
    export: { excluded: "a live or pending sign-in credential, never exported" },
    erasure: "swept",
  },
  accountSessions: {
    retention: "window",
    export: { excluded: "a live or pending sign-in credential, never exported" },
    erasure: "swept",
    people: {
      personId: {
        kind: "login",
        merge: "refuse",
        erase: "delete",
        eraseIn: "scrubDiverLogin",
        eraseBy: "userAccountId",
      },
    },
  },
  accountSecurity: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "TOTP seeds and recovery-code hashes are credentials" },
    erasure: "swept",
  },
  accountStepUps: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "short-lived second-factor grants are credentials" },
    erasure: {
      kept: "cleared by ON DELETE CASCADE from the account_sessions rows the erasure deletes; user_accounts is retained with its identity redacted and disabled",
    },
  },
  authProviderAccounts: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "functionally unused auth-adapter scaffolding, but credential-shaped" },
    erasure: "swept",
  },
  authVerifications: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "functionally unused auth-adapter scaffolding, but credential-shaped" },
    erasure: {
      outside:
        "better-auth's `verification` model: no foreign key at all, names its person as text in `identifier`. The erasure sweeps it by that column, because a pending row holds an address in clear and a live bearer token in `value`",
    },
  },
} satisfies TableFactsOf<typeof tables>;
