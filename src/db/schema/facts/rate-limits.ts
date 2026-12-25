import type * as tables from "../rate-limits";
import type { TableFactsOf } from "./table-facts";

export const rateLimitsFacts = {
  rateLimitBuckets: {
    retention: { outside: "idle buckets are swept by the limiter itself" },
    export: { excluded: "abuse-control counters keyed by hash, not a shop record" },
    erasure: {
      outside:
        "token buckets keyed by a hash of an IP, email or link; swept when idle, holds no person",
    },
  },
} satisfies TableFactsOf<typeof tables>;
