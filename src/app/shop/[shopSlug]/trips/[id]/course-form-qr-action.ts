"use server";

import QRCode from "qrcode";
import { requireShopSurface } from "@/features/accounts/session";
import { issueCounterCourseForms } from "@/features/training/course-counter-qr";
import { courseFormsLinkPath } from "@/lib/bookings/booking-capabilities";
import { publicAppUrl } from "@/lib/messages/notifications";
import { uuidParam } from "@/lib/platform/uuid";

/** One forms-only capability, encoded locally; the raw URL never becomes UI copy. */
export async function issueCourseFormQrAction(
  shopSlug: string,
  tripId: string,
  bookingId: string,
): Promise<{ ok: true; qr: string } | { ok: false }> {
  const { db, shop } = await requireShopSurface(shopSlug);
  const origin = publicAppUrl();
  if (!origin || !uuidParam(tripId) || !uuidParam(bookingId)) return { ok: false };
  const issued = await issueCounterCourseForms(db, { shopId: shop.id, tripId, bookingId });
  if (!issued) return { ok: false };
  const url = new URL(courseFormsLinkPath(issued.token), `${origin}/`).toString();
  return { ok: true, qr: await QRCode.toDataURL(url, { margin: 4, width: 256 }) };
}
