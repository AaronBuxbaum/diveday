import type { ComponentProps } from "react";

/**
 * A picture `next/image` cannot serve: a `data:` or `blob:` URL, a capability-scoped route, a shop's
 * own logo at any address, or a card the image renderer draws. Every other picture uses `next/image`.
 */
export function RawImage({ alt, ...props }: ComponentProps<"img"> & { alt: string }) {
  // biome-ignore lint/performance/noImgElement: next/image cannot serve these addresses, and every one of them is drawn here
  return <img alt={alt} {...props} />;
}
