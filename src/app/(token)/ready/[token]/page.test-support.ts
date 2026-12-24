import type { ReactNode } from "react";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { fileScopedShopContext } from "@/test/db";
import ReadyTokenLayout from "./layout";
import ReadyTokenPage from "./page";

export type Context = ReturnType<typeof fileScopedShopContext>;
export type Search = {
  saved?: string;
  error?: string;
  pay?: string;
  cancelled?: string;
  booked?: string;
  sent?: string;
};

export async function readinessToken(ctx: Context, bookingId: string): Promise<string> {
  const issued = await issueBookingCapability(ctx.db, {
    shopId: ctx.shop.id,
    bookingId,
    purpose: "readiness",
  });
  if (!issued) throw new Error(`no readiness link for booking ${bookingId}`);
  return issued.token;
}

export function readyPage(token: string, search: Search = {}): Promise<unknown> {
  return ReadyTokenPage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(search),
  });
}

export function readyLayout(children: ReactNode): unknown {
  return ReadyTokenLayout({ children });
}

export {
  drawn,
  type Element,
  elementsOf,
  everyElement,
  type Props,
} from "@/test/server-tree";
