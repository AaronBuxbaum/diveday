import type { ComponentProps } from "react";

/**
 * A picture `next/image` cannot serve: a `data:` or `blob:` URL, a capability-scoped route, a shop's
 * own logo at any address, or a card the image renderer draws. Every other picture uses `next/image`;
 * the lint configuration allows a plain `<img>` in this file only.
 */
export function RawImage({ alt, ...props }: ComponentProps<"img"> & { alt: string }) {
  return <img alt={alt} {...props} />;
}
