import type * as tables from "../passkeys";
import type { TableFactsOf } from "./table-facts";

export const passkeysFacts = {
  accountPasskeys: {
    retention: { outside: "live credential state, deleted with its staff account" },
    export: { excluded: "a live or pending sign-in credential, never exported" },
    erasure: "swept",
  },
  accountPasskeyChallenges: {
    retention: "window",
    export: { excluded: "a live or pending sign-in credential, never exported" },
    erasure: "swept",
  },
} satisfies TableFactsOf<typeof tables>;
