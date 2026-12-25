"use client";

import type { ComponentProps } from "react";
import { useHydrated } from "@/components/use-hydrated";

export function TapButton({
  type = "button",
  disabled,
  ...button
}: Omit<ComponentProps<"button">, "type"> & { type?: "button" | "submit" }) {
  const live = useHydrated();
  return (
    <button
      {...button}
      type={type}
      disabled={disabled || !live}
      data-tap-waiting={live ? undefined : ""}
    />
  );
}
