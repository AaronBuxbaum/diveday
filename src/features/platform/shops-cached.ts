import { connection } from "next/server";
import { cache } from "react";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";

// Apart from `./shops`, which the seed graph imports: its `getDb()` made an import cycle (`scripts/check-import-cycles.mjs`).

/**
 * The same row, read once per render: a `/s/**` page read its slug five times against a five-connection pool.
 * A second reader, not a memo on `getShopBySlug`: that takes an executor (sometimes a transaction), and `cache()` keys on identity, so it would miss or serve a pool row to a transaction.
 * Request-scoped only. A layout pass and a page pass are separate scopes under Cache Components, so five reads become two, not one (see `inHorizonReadiness`).
 */
export const shopBySlugCached = cache(async (slug: string) => {
  // PGlite runs synchronously in wasm: keep this read out of the static shell.
  await connection();
  return getShopBySlug(await getDb(), slug);
});
