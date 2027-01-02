import { cookies, headers } from "next/headers";
import { z } from "zod";
import { type AppDb, getDb } from "@/db/client";
import { pageSpeeds, siteVisits } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { isQuietDemoDevice, QUIET_DEMO_COOKIE } from "@/features/demo/quiet-demo-device";
import { recovered } from "@/features/platform/action-failure";
import { isAutomatedAgent } from "@/features/platform/automated-browser";
import { authSecret } from "@/lib/accounts/auth-secret";
import type { WebVitalsBeacon } from "@/lib/platform/observability/web-vitals-beacon";
import { clientIp } from "@/lib/platform/request-ip";
import { deriveLabelKey, signPayload } from "@/lib/platform/signed-token";
import {
  arrivalSource,
  deviceOf,
  type SiteArea,
  type SiteVisitKind,
  visitedPage,
} from "@/lib/reports/site-visits";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { isValidTimeZone } from "@/lib/time/format";

const text = z.string().max(300).nullish();

export const siteVisitBeaconSchema = z.object({
  kind: z.enum(["view", "call", "email"]),
  path: z.string().min(1).max(2_048),
  arrival: z.object({ referrerHost: text, utmSource: text, utmCampaign: text }).nullish(),
  timeZone: z.string().max(60).refine(isValidTimeZone).nullish().catch(null),
});

export type SiteVisitBeacon = z.infer<typeof siteVisitBeaconSchema>;

type Visitor = { visitor: string; device: ReturnType<typeof deviceOf>; host: string };

/** One browser for one UTC day: tomorrow the same browser gets a different code. */
export function visitorCode(ip: string | null, userAgent: string, now: Date): string {
  if (!authSecret) throw new Error("AUTH_SECRET is required to count a visitor.");
  const day = calendarDateInTimezone(now, "UTC");
  const key = deriveLabelKey(authSecret, `diveday-site-visitor-${day}`);
  return signPayload(key, `${ip ?? ""}|${userAgent}`).slice(0, 22);
}

/** Who is asking, or null for a robot and for a browser the founder marked as his own. */
async function currentVisitor(now: Date): Promise<Visitor | null> {
  const [requestHeaders, jar] = await Promise.all([headers(), cookies()]);
  const userAgent = requestHeaders.get("user-agent") ?? "";
  if (!userAgent || isAutomatedAgent(userAgent)) return null;
  if (isQuietDemoDevice(jar.get(QUIET_DEMO_COOKIE)?.value)) return null;
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "";
  return {
    visitor: visitorCode(await clientIp(requestHeaders), userAgent, now),
    device: deviceOf(userAgent),
    host: host.replace(/:\d+$/, ""),
  };
}

async function shopArea(db: AppDb, slug: string, area: SiteArea): Promise<SiteArea | null> {
  const shop = await getShopBySlug(db, slug);
  if (!shop) return null;
  return shop.isDemo ? "demo" : area;
}

type Seen = {
  kind: SiteVisitKind;
  path: string;
  arrival?: SiteVisitBeacon["arrival"];
  timeZone?: string | null;
};

async function store({ kind, path, arrival, timeZone = null }: Seen): Promise<void> {
  const now = nowDate();
  const visited = visitedPage(path);
  const who = await currentVisitor(now);
  if (!visited || !who) return;
  const db = await getDb();
  const { page, shopSlug } = visited;
  const area = shopSlug ? await shopArea(db, shopSlug, visited.area) : visited.area;
  if (!area) return;
  const { visitor, device, host } = who;
  const from = arrival ? arrivalSource(arrival, host) : { source: null, campaign: null };
  await db
    .insert(siteVisits)
    .values({ kind, area, page, shopSlug, visitor, device, timeZone, visitedAt: now, ...from });
}

export function recordSiteVisit(beacon: SiteVisitBeacon): Promise<void> {
  return recovered("site_visit", undefined, () => store(beacon));
}

/** What a visit led to, under the same day's code as its page views. */
export function recordSiteOutcome(
  kind: Extract<SiteVisitKind, "demo" | "setup" | "booking">,
  path: string,
): Promise<void> {
  return recovered("site_outcome", undefined, () => store({ kind, path }));
}

export function recordPageSpeed(beacon: WebVitalsBeacon, path: string): Promise<void> {
  return recovered("page_speed", undefined, async () => {
    const visited = visitedPage(path);
    const who = await currentVisitor(nowDate());
    if (!visited || !who) return;
    const values = new Map(beacon.metrics.map(({ name, value }) => [name, value]));
    const milliseconds = (name: "LCP" | "INP" | "TTFB") => {
      const value = values.get(name);
      return value === undefined ? null : Math.round(value);
    };
    await (await getDb()).insert(pageSpeeds).values({
      page: visited.page,
      device: who.device,
      lcpMs: milliseconds("LCP"),
      inpMs: milliseconds("INP"),
      cls: values.get("CLS") ?? null,
      ttfbMs: milliseconds("TTFB"),
    });
  });
}
