import { after } from "next/server";
import { reportRenderQueries, withQueryStats } from "@/lib/platform/observability/query-timing";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type TokenThrottle = {
  readonly bucket: string;
  readonly limit: RateLimitConfig;
  readonly by: "address" | "token";
};

export type TokenAsk<Params> = {
  readonly request: Request;
  readonly params: Params;
  readonly token: string;
};

type TokenSource<Params> = Params extends { readonly token: string }
  ? { readonly token?: undefined }
  : { readonly token: (request: Request) => string | null };

export type TokenRouteSpec<Params extends object, Opened> = TokenSource<Params> & {
  readonly throttle: readonly [TokenThrottle, ...TokenThrottle[]];
  readonly countQueriesAs?: string;
  readonly open: (ask: TokenAsk<Params>) => Promise<Opened | null>;
  readonly refused?: () => Response;
  readonly run: (ask: TokenAsk<Params> & { readonly opened: Opened }) => Promise<Response>;
};

export type TokenRoute<Params extends object> = (
  request: Request,
  context: { params: Promise<Params> },
) => Promise<Response>;

const NO_STORE = { "Cache-Control": "no-store" } as const;

const notFound = () => new Response("Not found", { status: 404, headers: NO_STORE });

const tooMany = () =>
  new Response("Too many requests", {
    status: 429,
    headers: { ...NO_STORE, "Retry-After": "60" },
  });

function presentedToken(
  source: ((request: Request) => string | null) | undefined,
  request: Request,
  params: { readonly token?: unknown },
): string {
  if (source) return source(request) ?? "";
  return typeof params.token === "string" ? params.token : "";
}

async function withinLimits(
  throttle: readonly TokenThrottle[],
  request: Request,
  token: string,
): Promise<boolean> {
  const ip = await clientIp(request.headers);
  for (const { bucket, limit, by } of throttle) {
    const key = rateLimitKey(bucket, by === "address" ? ip : token);
    if (!(await checkRateLimit(key, limit)).allowed) return false;
  }
  return true;
}

export function tokenRoute<Opened, Params extends object = { token: string }>(
  spec: TokenRouteSpec<Params, Opened>,
): TokenRoute<Params> {
  const refused = spec.refused ?? notFound;
  const answer: TokenRoute<Params> = async (request, context) => {
    const params = await context.params;
    const token = presentedToken(spec.token, request, params);
    if (!(await withinLimits(spec.throttle, request, token))) return tooMany();
    if (!token) return refused();
    const ask = { request, params, token };
    const opened = await spec.open(ask);
    return opened === null ? refused() : spec.run({ ...ask, opened });
  };
  const route = spec.countQueriesAs;
  if (!route) return answer;
  return async (request, context) => {
    const { result } = await withQueryStats(() => {
      reportRenderQueries(route, after);
      return answer(request, context);
    });
    return result;
  };
}
