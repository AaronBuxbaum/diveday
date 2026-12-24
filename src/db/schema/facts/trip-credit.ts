import type * as tables from "../trip-credit";
import type { TableFactsOf } from "./table-facts";

export const tripCreditFacts = {
  tripCreditEntries: { retention: "unbounded", export: "file" },
} satisfies TableFactsOf<typeof tables>;
