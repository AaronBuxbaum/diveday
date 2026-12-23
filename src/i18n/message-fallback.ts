import { fieldOf } from "@/lib/platform/unknown-value";
/**
 * Resolve an English fallback from any message bundle without importing that
 * bundle here. Keeping the bundle as an argument lets narrow client bundles
 * such as the offline manifest reuse the lookup without pulling in all staff
 * messages.
 */
export function messageFallback(messages: unknown, key: string): string {
  const value = key.split(".").reduce<unknown>((node, part) => fieldOf(node, part), messages);

  return typeof value === "string" ? value : key;
}
