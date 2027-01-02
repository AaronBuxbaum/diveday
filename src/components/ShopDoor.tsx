"use client";

import Link from "next/link";
import { type ReactNode, useSyncExternalStore } from "react";
import { SHOP_DOOR_COOKIE, shopDoorSlug } from "@/lib/accounts/shop-door-cookie";
import { cookieValue } from "@/lib/platform/document-cookie";
import { staffShopRoot } from "@/lib/platform/staff-destinations";

const neverChangesUnderThePage = () => () => {};
const signedInShop = () => shopDoorSlug(cookieValue(document.cookie, SHOP_DOOR_COOKIE));
const signedOut = () => null;

/** The signed-in staffer's shop, or null: always null in the HTML, which every visitor shares. */
export function useSignedInShop(): string | null {
  return useSyncExternalStore(neverChangesUnderThePage, signedInShop, signedOut);
}

/** A signed-in staffer's way back to their shop, in place of what everybody else is offered. */
export function ShopDoor({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}) {
  const shopSlug = useSignedInShop();
  if (!shopSlug) return children;
  return (
    <Link href={staffShopRoot(shopSlug)} className={className}>
      {label}
    </Link>
  );
}
