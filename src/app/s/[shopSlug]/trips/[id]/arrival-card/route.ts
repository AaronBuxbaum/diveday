import { type NextRequest, NextResponse } from "next/server";
import { arrivalDockCallLine } from "@/components/arrival-card-facts";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { getBookingPickupTime } from "@/db/bookings/bookings";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getTripWithBooked, listTripScheduleDays } from "@/db/trips/trips";
import { arrivalCardDocument, escapeHtml } from "@/features/boarding/arrival-card-document";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { publicAppUrl } from "@/lib/messages/notifications";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { uuidParam } from "@/lib/platform/uuid";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { type ShopAddressParts, shopAddressLines } from "@/lib/shop-setup/shop-address";
import { formatShortDate, formatTime, formatTimeRangeTz } from "@/lib/time/format";
import { courseDaysForMeetings } from "@/lib/training/courses";

/**
 * A deliberately boring HTML download: it is a saved post-booking place card,
 * authorized by the Ready capability and never a copy of the private Ready page.
 *
 * **It carries no credential.** The card is a file: the diver saves it, prints
 * it, and can forward it, so the readiness token in the URL that authorized
 * this download never appears in it — that token is their medical, waiver and
 * payment surface, and paper left in a hotel lobby cannot be revoked. Nor does
 * the raw `bookings.id`: a database id printed on a diver-facing surface is an
 * identifier we can never take back.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ shopSlug: string; id: string }> },
) {
  const { shopSlug, id } = await params;
  if (!uuidParam(id)) return new NextResponse("Not found", { status: 404 });
  const bookingToken = request.nextUrl.searchParams.get("booking")?.trim();
  if (!bookingToken) return new NextResponse("Not found", { status: 404 });

  // Before the hash comparison, like every other capability door: an
  // unthrottled version would let one caller walk tokens. Refused as the same
  // 404 as every other refusal, so a throttle can answer no question the token
  // could not.
  if (
    !(
      await checkRateLimit(
        rateLimitKey("arrival-card", await clientIp()),
        RATE_LIMITS.capabilityAction,
      )
    ).allowed
  ) {
    return new NextResponse("Not found", { status: 404 });
  }

  const db = await getDb();
  const capability = await verifyBookingCapability(db, {
    token: bookingToken,
    purpose: "readiness",
  });
  // Scoped to the departure in the path: a live token is a token for *one*
  // booking, and it must not resolve through some other trip's URL. The
  // cancelled booking and the called-off departure are `verifyBookingCapability`'s
  // own refusals, so the card reads three fields off the capability rather
  // than paying for the whole readiness page to learn them.
  if (!capability || capability.tripId !== id) {
    return new NextResponse("Not found", { status: 404 });
  }

  const shop = await getShopBySlug(db, shopSlug);
  if (!shop || shop.id !== capability.shopId) {
    return new NextResponse("Not found", { status: 404 });
  }
  const trip = await getTripWithBooked(db, shop.id, id);
  // A rehearsal has no public URL (ADR 20261012-rehearsal-departures), so no file either.
  if (trip?.status !== "scheduled" || trip.isRehearsal) {
    return new NextResponse("Not found", { status: 404 });
  }

  const locale = await requestLocale(shop.defaultLocale);
  const t = diverTranslator(locale);
  const address: ShopAddressParts = {
    street: shop.addressStreet,
    locality: shop.addressLocality,
    region: shop.addressRegion,
    postalCode: shop.addressPostalCode,
    country: shop.addressCountry,
  };
  const customLabel = trip.meetingPointLabel?.trim() || null;
  const customAddress = trip.meetingPointAddress?.trim() || null;
  const label = customLabel ?? shop.name;
  const addressText = customAddress ?? shopAddressLines(address).join(", ");
  // The one link inside a file the diver keeps, so it is built from the
  // canonical origin rather than this request's `Host`. A Host-derived link is
  // fine for a redirect back to a sibling page and wrong on paper: whatever
  // hostname the download happened to be made through — a preview deployment,
  // a proxy, a forged header — is printed into a card nobody can correct
  // afterwards. `publicAppUrl` exists for exactly this and refuses to come
  // from a header; the request's own origin stays as the fallback for a
  // deployment whose `APP_HOST` does not validate.
  const tripUrl = new URL(publicTripPath(shopSlug, id), publicAppUrl() ?? request.url).toString();
  const support = [shop.contactPhone, shop.contactEmail].filter(Boolean).join(" · ");
  // The "be at the dock by" line `/ready` gives, on the paper a diver has at
  // the dock (issue #2034) — omitted, as there, for a diver being collected
  // from their hotel, and when the shop asks for no lead time.
  const pickupTime = await getBookingPickupTime(db, shop.id, capability.bookingId);
  const courseSession = trip.courseId !== null;
  const meetingDays = courseSession ? await listTripScheduleDays(db, shop.id, id) : [];
  const courseDays = courseDaysForMeetings(trip.course?.scheduleDays ?? [], meetingDays.length);
  const firstWindow = meetingDays[0] ?? trip;
  const dockCallLine = pickupTime
    ? null
    : courseSession
      ? t("ready.courseStartLine", {
          time: formatTime(firstWindow.startsAt, locale, shop.timezone),
        })
      : arrivalDockCallLine(t, trip.startsAt, shop.dockCallMinutes, locale, shop.timezone);
  const filename = `${shopSlug.replace(/[^a-z0-9_-]/gi, "-")}-arrival-card.html`;
  const html = arrivalCardDocument({
    locale,
    title: `${t("trip.arrivalHeading")} · ${trip.title}`,
    shopName: shop.name,
    tripTitle: trip.title,
    when: `${formatShortDate(firstWindow.startsAt, locale, shop.timezone)} · ${formatTimeRangeTz(firstWindow.startsAt, firstWindow.endsAt, locale, shop.timezone)}`,
    dockCallLine,
    fields: [
      ...meetingDays.map((day, index) => ({
        label: formatShortDate(day.startsAt, locale, shop.timezone),
        value: [
          formatTimeRangeTz(day.startsAt, day.endsAt, locale, shop.timezone),
          courseDays[index]?.meetingPlace,
        ]
          .filter(Boolean)
          .join(" · "),
      })),
      { label: t("trip.arrivalAtShop"), value: label },
      { label: t("trip.arrivalAddress"), value: addressText },
      { label: t("trip.arrivalLandmark"), value: trip.arrivalLandmark },
      { label: t("trip.arrivalLookFor"), value: trip.arrivalLookFor },
      { label: t("trip.arrivalParking"), value: trip.arrivalParkingNote },
      { label: t("trip.arrivalTransit"), value: trip.arrivalTransitNote },
      { label: t("trip.arrivalFirstInteraction"), value: trip.arrivalFirstInteraction },
      { label: t("trip.arrivalSupport"), value: support },
    ],
    footerHtml: `<p><a href="${escapeHtml(tripUrl)}">${escapeHtml(t("trip.openPublicTrip"))}</a></p>`,
  });

  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
