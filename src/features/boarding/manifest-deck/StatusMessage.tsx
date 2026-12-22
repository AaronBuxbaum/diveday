"use client";

import { byPlace } from "@/components/ui/by-place";

export function StatusMessage({ message }: { message: string }) {
  return byPlace(message.split("\n"), (line, index) => (
    <span>
      {index > 0 ? <br /> : null}
      {line}
    </span>
  ));
}
