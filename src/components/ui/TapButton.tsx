"use client";

import type { ComponentProps } from "react";
import { useHydrated } from "@/components/use-hydrated";

export function TapButton({
  type = "button",
  disabled,
  className,
  ...button
}: Omit<ComponentProps<"button">, "type"> & { type?: "button" | "submit" }) {
  const hydrated = useHydrated();
  const live = hydrated || type === "submit";
  return (
    <button
      {...button}
      type={type}
      disabled={disabled || !live}
      className={live ? className : `opacity-70 ${className ?? ""}`.trim()}
      data-tap-waiting={live ? undefined : ""}
    />
  );
}
