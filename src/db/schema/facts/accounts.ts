import type * as tables from "../accounts";
import type { TableFactsOf } from "./table-facts";

export const accountsFacts = {
  accountSignInChallenges: {
    retention: "window",
    export: { excluded: "a live or pending sign-in credential, never exported" },
  },
  accountSessions: {
    retention: "window",
    export: { excluded: "a live or pending sign-in credential, never exported" },
  },
  accountSecurity: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "TOTP seeds and recovery-code hashes are credentials" },
  },
  accountStepUps: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "short-lived second-factor grants are credentials" },
  },
  authProviderAccounts: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "functionally unused auth-adapter scaffolding, but credential-shaped" },
  },
  authVerifications: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "functionally unused auth-adapter scaffolding, but credential-shaped" },
  },
} satisfies TableFactsOf<typeof tables>;
