import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { readCappedText } from "@/features/platform/capped-text";
import { connectionForRoute } from "@/features/platform/render-connection";
import type { TokenRouteSpec } from "@/features/platform/token-route";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import type { WalletPlatform } from "@/lib/boarding/wallet-passes";
import { escapeHtml } from "@/lib/platform/html";
import { log } from "@/lib/platform/log";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { configuredWalletPlatforms } from "./config";
import { walletPlatformForAgent } from "./rules";
import { applePassService } from "./service";
import { googleSaveUrl, issueWalletPass, renderApplePass } from "./store";

const WALLET_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};
const empty = (status: number) => new Response(null, { status, headers: WALLET_HEADERS });
const walletRedirect = (url: string) =>
  new Response(null, { status: 302, headers: { ...WALLET_HEADERS, Location: url } });

export function walletUrlForToken(token: string, enabled = true): string | undefined {
  return enabled && configuredWalletPlatforms().length
    ? `/ready/${encodeURIComponent(token)}/wallet`
    : undefined;
}

type OpenedDeparture = {
  readonly bookingId: string;
  readonly shop: NonNullable<Awaited<ReturnType<typeof getShopById>>>;
};

/** The capability authorizes only this booking, regardless of request body, query or headers. */
export function walletDeparture(
  route: string,
  platform?: WalletPlatform,
): TokenRouteSpec<{ token: string }, OpenedDeparture> {
  return {
    countQueriesAs: route,
    throttle: [{ bucket: "ready-wallet", limit: RATE_LIMITS.capabilityDownload, by: "address" }],
    refused: () => empty(404),
    open: async ({ token }) => {
      const platforms = configuredWalletPlatforms();
      if (!platforms.length || (platform && !platforms.includes(platform))) return null;
      const db = await getDb();
      const capability = await verifyBookingCapability(db, { token, purpose: "readiness" });
      const shop = capability ? await getShopById(db, capability.shopId) : null;
      return capability && shop?.walletPassesEnabled
        ? { bookingId: capability.bookingId, shop }
        : null;
    },
    run: ({ request, token, opened }) => departureResponse(request, token, opened, platform),
  };
}

async function departureResponse(
  request: Request,
  token: string,
  { bookingId, shop }: OpenedDeparture,
  platform?: WalletPlatform,
): Promise<Response> {
  const platforms = configuredWalletPlatforms();
  try {
    const db = await getDb();
    const locale = await requestLocale(shop.defaultLocale);
    if (!platform) {
      const chosen = walletPlatformForAgent(request.headers.get("User-Agent") ?? "", platforms);
      const base = `/ready/${encodeURIComponent(token)}/wallet`;
      if (chosen) return walletRedirect(`${base}/${chosen}`);
      const t = diverTranslator(locale);
      const links = platforms
        .map(
          (name) =>
            `<p><a href="${escapeHtml(`${base}/${name}`)}">${escapeHtml(t(`wallet.${name}`))}</a></p>`,
        )
        .join("");
      return new Response(
        `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t("wallet.choose"))}</title></head><body><main><h1>${escapeHtml(t("wallet.choose"))}</h1>${links}</main></body></html>`,
        {
          headers: {
            ...WALLET_HEADERS,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
          },
        },
      );
    }
    const pass = await issueWalletPass(db, {
      bookingId,
      shopId: shop.id,
      locale,
      platform,
    });
    if (!pass) return empty(404);
    if (platform === "google") {
      const url = await googleSaveUrl(db, pass.id);
      return url ? walletRedirect(url) : empty(404);
    }
    const rendered = await renderApplePass(db, pass.id);
    return rendered
      ? new Response(Buffer.from(rendered.bytes), {
          headers: {
            ...WALLET_HEADERS,
            "Content-Type": "application/vnd.apple.pkpass",
            "Content-Disposition": 'attachment; filename="departure.pkpass"',
          },
        })
      : empty(404);
  } catch {
    log("wallet_pass.request_failed", "error");
    return empty(503);
  }
}

export type AppleRouteParams = {
  deviceLibraryIdentifier?: string;
  passTypeIdentifier?: string;
  serialNumber?: string;
};
type AppleWalletRequest = "register" | "unregister" | "updated" | "latest";

const MAX_REGISTRATION_BYTES = 4_096;

function jsonOrNull(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
}

const identifier = (text: string | undefined) => !!text && /^[A-Za-z0-9._-]{1,256}$/.test(text);

/** One protocol boundary for all PassKit handlers. Raw device logs are deliberately discarded. */
async function appleServiceResponse(
  request: Request,
  params: AppleRouteParams,
  kind: AppleWalletRequest,
): Promise<Response> {
  if (
    !identifier(params.passTypeIdentifier) ||
    (kind !== "latest" && !identifier(params.deviceLibraryIdentifier))
  )
    return empty(404);
  const token =
    /^ApplePass ([A-Za-z0-9_-]{16,256})$/i.exec(request.headers.get("Authorization") ?? "")?.[1] ??
    "";
  if (!token && kind !== "updated") return empty(401);
  const identity = {
    passTypeIdentifier: params.passTypeIdentifier ?? "",
    serialNumber: params.serialNumber ?? "",
    token,
  };
  const registration = {
    ...identity,
    deviceLibraryIdentifier: params.deviceLibraryIdentifier ?? "",
  };
  try {
    const db = await getDb();
    if (kind === "register") {
      const body = jsonOrNull(await readCappedText(request.body, MAX_REGISTRATION_BYTES));
      if (
        !body ||
        typeof body !== "object" ||
        !("pushToken" in body) ||
        typeof body.pushToken !== "string" ||
        !/^[a-f0-9]{32,256}$/i.test(body.pushToken)
      )
        return empty(400);
      return empty(
        await applePassService.register(db, { ...registration, pushToken: body.pushToken }),
      );
    }
    if (kind === "unregister") return empty(await applePassService.unregister(db, registration));
    if (kind === "updated") {
      const result = await applePassService.updatedSince(db, {
        ...registration,
        passesUpdatedSince:
          new URL(request.url).searchParams.get("passesUpdatedSince") ?? undefined,
      });
      return result === 204 ? empty(204) : Response.json(result, { headers: WALLET_HEADERS });
    }
    const since = request.headers.get("If-Modified-Since");
    const parsed = since ? new Date(since) : undefined;
    const result = await applePassService.latest(db, {
      ...identity,
      ifModifiedSince: parsed && Number.isFinite(parsed.getTime()) ? parsed : undefined,
    });
    return typeof result === "number"
      ? empty(result)
      : new Response(Buffer.from(result.bytes), {
          headers: {
            ...WALLET_HEADERS,
            "Content-Type": "application/vnd.apple.pkpass",
            "Last-Modified": result.lastModified.toUTCString(),
          },
        });
  } catch {
    log("wallet_pass.request_failed", "error");
    return empty(503);
  }
}

export type AppleWalletRoute = (
  request: Request,
  context: { params: Promise<AppleRouteParams> },
) => Promise<Response>;

export function appleWalletRoute(kind: AppleWalletRequest, route?: string): AppleWalletRoute {
  return async (request, context) => {
    if (route) await connectionForRoute(route);
    if (!configuredWalletPlatforms().includes("apple")) return empty(404);
    return appleServiceResponse(request, await context.params, kind);
  };
}
