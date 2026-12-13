import type { seededShopContext } from "@/test/db";

export type SeededContext = Awaited<ReturnType<typeof seededShopContext>>;
