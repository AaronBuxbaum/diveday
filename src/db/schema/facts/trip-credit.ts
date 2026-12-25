import type * as tables from "../trip-credit";
import type { TableFactsOf } from "./table-facts";

export const tripCreditFacts = {
  tripCreditEntries: {
    retention: {
      unbounded:
        "These entries are the promotional balance itself; pruning a grant, debit, or restoration changes spendable value. Requested erasure anonymizes the beneficiary, not the economic journal. ADR 20261116-promotional-trip-credit-ledger.",
    },
    export: "file",
    exportWithout: {
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: {
      kept: "Promotional value and its economic journal retain anonymous beneficiary ids; erasure removes personal data from the person record, never changes outstanding balances (ADR 20261116-promotional-trip-credit-ledger).",
    },
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy:
          "promotional value and its economic history retain anonymous ids; identity merge is audited and changes no amount",
        export: "own",
      },
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who explicitly granted or redeemed promotional value; actor names resolve from the current person record",
        erase: "keep",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
