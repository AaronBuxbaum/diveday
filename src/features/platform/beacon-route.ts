import { readCappedText } from "@/features/platform/capped-text";
import { flushLogs } from "@/features/platform/log-shipping";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type BeaconRouteSpec = {
  readonly bucket: string;
  readonly limit: RateLimitConfig;
  readonly maxBytes: number;
  readonly answer?: 200 | 204;
  readonly record: (body: unknown) => void | Promise<void>;
};

export type BeaconRoute = (request: Request) => Promise<Response>;

type Read = { readonly body: unknown } | null;

async function readBeacon(spec: BeaconRouteSpec, request: Request): Promise<Read> {
  const ip = await clientIp(request.headers);
  if (!(await checkRateLimit(rateLimitKey(spec.bucket, ip), spec.limit)).allowed) return null;
  if (Number(request.headers.get("content-length")) > spec.maxBytes) return null;
  const raw = await readCappedText(request.body, spec.maxBytes);
  if (!raw) return null;
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return null;
  }
}

export function beaconRoute(spec: BeaconRouteSpec): BeaconRoute {
  return async (request) => {
    const read = await readBeacon(spec, request);
    if (read) {
      await spec.record(read.body);
      await flushLogs();
    }
    return new Response(null, { status: spec.answer ?? 204 });
  };
}
