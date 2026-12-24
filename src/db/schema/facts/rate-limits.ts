import type * as tables from "../rate-limits";
import type { TableFactsOf } from "./table-facts";

export const rateLimitsFacts = {
  rateLimitBuckets: {
    retention: { outside: "idle buckets are swept by the limiter itself" },
    export: { excluded: "abuse-control counters keyed by hash, not a shop record" },
  },
} satisfies TableFactsOf<typeof tables>;
