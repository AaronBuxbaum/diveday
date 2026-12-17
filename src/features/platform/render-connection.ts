import { after, connection } from "next/server";
import { reportRenderQueries } from "@/lib/platform/observability/query-timing";

/** So the `render.db_queries` line names its route. */
export async function connectionForRoute(
  route: string,
  options?: { fallback?: boolean },
): Promise<void> {
  await connection();
  reportRenderQueries(route, after, options);
}
