"use client";

import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";

function refuseMissingCopy(error: Error): never {
  throw error;
}

/** The client half of `DiverIntlProvider`; nothing else mounts it. */
export function DiverCopyBoundary(
  props: Pick<
    ComponentProps<typeof NextIntlClientProvider>,
    "locale" | "messages" | "timeZone" | "now" | "children"
  >,
) {
  return (
    <NextIntlClientProvider
      {...props}
      formats={{}}
      onError={inlinedEnvironment.NODE_ENV === "production" ? undefined : refuseMissingCopy}
    />
  );
}
