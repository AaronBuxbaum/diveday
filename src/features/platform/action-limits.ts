import {
  checkRateLimit,
  checkRateLimitFailClosed,
  type RateLimitConfig,
  rateLimitKey,
} from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type ActionLimit<Subject> = {
  readonly bucket: string;
  readonly config: RateLimitConfig;
  readonly per: "address" | ((subject: Subject) => string | null);
  readonly spend?: "once-others-allow";
  readonly failClosed?: true;
};

type NamedLimits<Subject> =
  | "spent-by-auth-endpoint"
  | "nothing-to-guard"
  | readonly [ActionLimit<Subject>, ...ActionLimit<Subject>[]];

export type ActionLimits<Subject, Request, Answer> =
  | {
      readonly limits: Exclude<NamedLimits<Subject>, string>;
      readonly limited: (request: Request) => Answer | Promise<Answer>;
    }
  | { readonly limits: Extract<NamedLimits<Subject>, string>; readonly limited?: never };

export async function withinLimits<Subject>(
  limits: NamedLimits<Subject>,
  subject: { readonly named: Subject } | null,
): Promise<boolean> {
  if (typeof limits === "string") return true;
  const address = await clientIp();
  const allows = async ({ bucket, config, per, failClosed }: ActionLimit<Subject>) => {
    const named = per === "address" ? null : subject && per(subject.named);
    if (per !== "address" && named === null) return true;
    const check = failClosed ? checkRateLimitFailClosed : checkRateLimit;
    return (await check(rateLimitKey(bucket, named ?? address), config)).allowed;
  };
  const together = await Promise.all(
    limits.filter((limit) => limit.spend !== "once-others-allow").map(allows),
  );
  if (!together.every(Boolean)) return false;
  for (const limit of limits) {
    if (limit.spend === "once-others-allow" && !(await allows(limit))) return false;
  }
  return true;
}
