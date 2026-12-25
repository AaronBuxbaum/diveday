import type * as tables from "../user-accounts";
import type { TableFactsOf } from "./table-facts";

export const userAccountsFacts = {
  userAccounts: {
    retention: { outside: "a credential that lives and dies with what it opens" },
    export: { excluded: "a live or pending sign-in credential, never exported" },
    erasure: "swept",
    people: {
      personId: {
        kind: "login",
        merge: "refuse",
        withoutShop: true,
        erase: "scrub",
        eraseIn: "scrubDiverLogin",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
