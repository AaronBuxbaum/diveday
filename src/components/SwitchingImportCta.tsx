"use client";

import Link from "next/link";
import { useSignedInShop } from "@/components/ShopDoor";
import { buttonClass } from "@/components/ui/button";
import { staffShopRoot } from "@/lib/platform/staff-destinations";

/**
 * The other direction of the import/switching link: a signed-in staffer reading a guide's "bring the file into
 * DiveDay" step jumps straight to their own shop's importer, which checks for itself who may use it.
 */
export function SwitchingImportCta({
  label,
  from,
}: {
  label: string;
  /** The guide's slug, so the importer can name the system bookings after today were sold in. */
  from?: string;
}) {
  const shopSlug = useSignedInShop();
  if (!shopSlug) return null;
  return (
    <div className="mt-8">
      <Link
        href={`${staffShopRoot(shopSlug)}/settings/import${from ? `?from=${encodeURIComponent(from)}` : ""}`}
        className={buttonClass({ variant: "outline" })}
      >
        {label}
      </Link>
    </div>
  );
}
