import type { ReactElement } from "react";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { fileScopedShopContext } from "@/test/db";
import ReadyTokenLayout from "./layout";
import ReadyTokenPage from "./page";

export type Context = ReturnType<typeof fileScopedShopContext>;
export type Props = Record<string, unknown> & { children?: unknown };
export type Element = ReactElement<Props>;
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

export function readyLayout(children: unknown): unknown {
  return ReadyTokenLayout({ children: children as never });
}

const AsyncFunction = (async () => undefined).constructor;

export async function drawn(
  node: unknown,
  through: ReadonlySet<unknown> = new Set(),
): Promise<unknown> {
  const settled = await node;
  if (settled === null || typeof settled !== "object") return settled;
  if (Array.isArray(settled)) return Promise.all(settled.map((child) => drawn(child, through)));
  if (!("type" in settled && "props" in settled)) return settled;
  const element = settled as Element;
  if (
    typeof element.type === "function" &&
    (element.type instanceof AsyncFunction || through.has(element.type))
  ) {
    const render = element.type as (props: Props) => unknown;
    return drawn(render(element.props), through);
  }
  const entries = await Promise.all(
    Object.entries(element.props ?? {}).map(
      async ([key, value]) => [key, await drawn(value, through)] as const,
    ),
  );
  return { ...element, props: Object.fromEntries(entries) };
}

export function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as Element;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

export function elementsOf(node: unknown, type: unknown): Element[] {
  return everyElement(node).filter((element) => element.type === type);
}
