import { CANNED_BENCH_NOTE } from "@/content/canned-answers";

/** The browser fleet's canned answer (`e2e-fixtures.ts`). */
export function benchNoteFixture(): unknown {
  return { message: CANNED_BENCH_NOTE };
}
