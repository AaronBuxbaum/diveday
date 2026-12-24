import type * as tables from "../trip-credit";
import type { TableFactsOf } from "./table-facts";

export const tripCreditFacts = {
  tripCreditEntries: {
    retention: "unbounded",
    export: "file",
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
