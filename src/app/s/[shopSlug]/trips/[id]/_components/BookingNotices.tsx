"use client";

import { useTranslations } from "next-intl";
import { ShopNotice } from "@/components/ui/outcome";

/**
 * Why the booking was refused, rendered inside the form beside the button that
 * was pressed — never above the form, where a party of three's worth of fields
 * puts it off screen. The staff-side equivalent is `FormStatus`
 * (src/components/ui/form.tsx); this one keeps the diver-facing `ShopNotice`
 * box, which is the weight a refused *purchase* deserves.
 */
export function ErrorNotice({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <ShopNotice tone="danger" className="mt-4">
      {message}
    </ShopNotice>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <span id={id} className="text-xs font-normal text-danger">
      {message}
    </span>
  );
}

export function PartySizeNotice({
  requested,
  remaining,
}: {
  requested: number;
  remaining: number;
}) {
  const t = useTranslations("booking");
  return requested > remaining ? (
    <p role="status" className="text-base text-muted">
      {t("partyExceedsSeats", { requested, remaining })}
    </p>
  ) : null;
}
