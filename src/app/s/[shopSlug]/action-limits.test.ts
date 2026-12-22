import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { diverTranslator } from "@/i18n/messages";
import { RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import "@/test/fake-i18n-request";
import { switchDemoRoleAction } from "@/app/actions/demo";
import { submitInquiryAction } from "@/app/actions/inquiry";
import { checkRateLimit, checkRateLimitFailClosed } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";
import { redirectedTo } from "@/test/harness";
import { askAnytimeAction } from "./actions";
import { buyPackageAction } from "./packages/actions";
import { registerAtShopAction } from "./register/actions";
import { readCardPhotoAtShopAction } from "./register/card-photo-action";
import { requestDiverSignIn } from "./sign-in/actions";
import { bookSpot, joinWaitlist, offerHandoff } from "./trips/[id]/actions";

const SHOP = "reef";
const EMAIL = "ana@example.com";
const PACKAGE = "00000000-0000-4000-8000-000000000001";
const TRIP = { shopSlug: SHOP, tripId: "00000000-0000-4000-8000-000000000002" };
const CARD = { data: "/9j/4AAQSkZJRg==", mediaType: "image/jpeg" };
const SLOW_DOWN = { error: diverTranslator("en-US")("common.rateLimited") };
const SENT = `/s/${SHOP}/sign-in?sent=1`;

function form(fields: Record<string, string> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const purchase = { packageId: PACKAGE, name: "Ana", email: EMAIL };
const buy = () => buyPackageAction(SHOP, {}, form(purchase));
const register = () => registerAtShopAction(SHOP, {}, form());
const readCard = () => readCardPhotoAtShopAction(SHOP, CARD);
const signIn = () => redirectedTo(() => requestDiverSignIn(SHOP, form({ email: EMAIL })));

const LIMITS = [
  [
    "askAnytime",
    "last-minute-list",
    CALLER_IP,
    RATE_LIMITS.lastMinuteListJoin,
    () => askAnytimeAction(SHOP, {}, form()),
    SLOW_DOWN,
  ],
  [
    "submitInquiry",
    "course-inquiry",
    CALLER_IP,
    RATE_LIMITS.courseInquiry,
    () => submitInquiryAction(SHOP, null, {}, form()),
    SLOW_DOWN,
  ],
  [
    "bookSpot",
    "booking",
    CALLER_IP,
    RATE_LIMITS.booking,
    () => bookSpot(TRIP, {}, form()),
    SLOW_DOWN,
  ],
  [
    "joinWaitlist",
    "waitlist",
    CALLER_IP,
    RATE_LIMITS.waitlistJoin,
    () => joinWaitlist(TRIP, {}, form()),
    SLOW_DOWN,
  ],
  [
    "offerHandoff",
    "booking-handoff-offer",
    CALLER_IP,
    RATE_LIMITS.capabilityAction,
    () => offerHandoff(TRIP, EMAIL),
    undefined,
  ],
  [
    "buyPackage",
    "package-purchase",
    CALLER_IP,
    RATE_LIMITS.packagePurchaseByIp,
    buy,
    { ...purchase, ...SLOW_DOWN },
  ],
  [
    "buyPackage",
    "package-purchase-email",
    `${SHOP}:${EMAIL}`,
    RATE_LIMITS.packagePurchaseByEmail,
    buy,
    { ...purchase, ...SLOW_DOWN },
  ],
  [
    "registerAtShop",
    "self-register-ip",
    CALLER_IP,
    RATE_LIMITS.selfRegisterByIp,
    register,
    SLOW_DOWN,
  ],
  [
    "registerAtShop",
    "self-register-shop",
    SHOP,
    RATE_LIMITS.selfRegisterByShop,
    register,
    SLOW_DOWN,
  ],
  ["readCardPhoto", "card-scan-ip", CALLER_IP, RATE_LIMITS.cardScanByIp, readCard, null],
  ["readCardPhoto", "card-scan-shop", SHOP, RATE_LIMITS.cardScanByShop, readCard, null],
  [
    "requestDiverSignIn",
    "diver-sign-in-ip",
    CALLER_IP,
    RATE_LIMITS.passwordResetRequestByIp,
    signIn,
    SENT,
  ],
  [
    "requestDiverSignIn",
    "diver-sign-in-email",
    `${SHOP}:${EMAIL}`,
    RATE_LIMITS.passwordResetRequestByEmail,
    signIn,
    SENT,
  ],
  [
    "switchDemoRole",
    "demo-switch",
    CALLER_IP,
    RATE_LIMITS.demoSwitch,
    () => redirectedTo(() => switchDemoRoleAction("owner", SHOP)),
    "/",
  ],
] as const;

const refused = new Set<string>();
const take = async (key: string) => ({ allowed: !refused.has(key), retryAfterMs: 0 });
const spent = (check: typeof checkRateLimit) => check.mock.calls.map(([key]) => key);

beforeEach(() => {
  refused.clear();
  checkRateLimit.mockImplementation(take);
  checkRateLimitFailClosed.mockImplementation(take);
  vi.mocked(getDb).mockClear();
});

describe("the storefront's limits", () => {
  it.each(LIMITS)("%s stops on %s before reading anything", async (...row) => {
    const [, bucket, subject, config, act, answer] = row;
    const key = rateLimitKey(bucket, subject);
    refused.add(key);
    expect(await act()).toEqual(answer);
    const check = bucket.startsWith("card-scan") ? checkRateLimitFailClosed : checkRateLimit;
    expect(check).toHaveBeenCalledWith(key, config);
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    ["registration", "self-register", register, checkRateLimit],
    ["card photo", "card-scan", readCard, checkRateLimitFailClosed],
  ])(
    "spends none of the shop's %s budget for an address over its own",
    async (_n, name, act, check) => {
      refused.add(rateLimitKey(`${name}-ip`, CALLER_IP));
      await act();
      expect(spent(check)).toEqual([rateLimitKey(`${name}-ip`, CALLER_IP)]);
    },
  );

  it("spends none of a buyer's email budget for an address over its own", async () => {
    refused.add(rateLimitKey("package-purchase", CALLER_IP));
    await buy();
    expect(spent(checkRateLimit)).toEqual([rateLimitKey("package-purchase", CALLER_IP)]);
  });

  it("spends nothing on a card photo or a handoff address it cannot read", async () => {
    expect(await readCardPhotoAtShopAction(SHOP, { data: "%", mediaType: "text/html" })).toBeNull();
    expect(await offerHandoff(TRIP, "nobody")).toBeUndefined();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(checkRateLimitFailClosed).not.toHaveBeenCalled();
  });
});
