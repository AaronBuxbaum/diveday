import type { APIRequestContext } from "@playwright/test";
import { z } from "zod";

import type { FactRequest } from "@/test/shop-facts/index";

export type { FactRequest };

const answer = z.object({ values: z.record(z.string(), z.unknown()) });

/**
 * **Put a shop into a state, through the one test door** (`POST /api/test/shop`,
 * issue #2759), and answer each fact's value keyed by its name. No `slug` is the
 * canonical `blue-mantis` fixture; a minted shop is named by its slug. The
 * registry writes the facts in its own order, whatever order they are named
 * in. A refusal fails the test here, naming the facts and the door's reason,
 * rather than leaving a capture of the wrong state.
 */
export async function seedFacts(
  request: APIRequestContext,
  facts: FactRequest[],
  options: { slug?: string; headers?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  const response = await request.post("/api/test/shop", {
    ...(options.headers ? { headers: options.headers } : {}),
    data: { ...(options.slug ? { slug: options.slug } : {}), facts },
  });
  if (!response.ok()) {
    throw new Error(
      `POST /api/test/shop ${JSON.stringify(facts)} returned ${response.status()}: ${await response.text()}`,
    );
  }
  return answer.parse(await response.json()).values;
}
