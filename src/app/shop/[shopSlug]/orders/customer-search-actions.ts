"use server";

import { z } from "zod";
import { type OrderableCustomer, searchOrderableCustomers } from "@/db/money/orders";
import { defineAnswer } from "@/features/platform/server-action";

type Found = { customers: OrderableCustomer[]; more: boolean };

/**
 * **The order forms' customer search**, asked as a staffer types.
 * Scoped to the signed-in staffer's own shop, live people only; a few matches
 * and whether there are more, never the whole shop.
 */
export const searchOrderCustomersAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: (): Found => ({ customers: [], more: false }),
  run: async ({ db, shopId }, [query]): Promise<Found> =>
    searchOrderableCustomers(db, shopId, query.slice(0, 100)),
});
