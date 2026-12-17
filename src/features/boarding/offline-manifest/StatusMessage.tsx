import { byPlace } from "@/components/ui/by-place";

/**
 * Preserve line boundaries in multi-record offline notices while keeping
 * their surrounding live status region.
 */
export function StatusMessage({ message }: { message: string }) {
  return byPlace(message.split("\n"), (line, index) => (
    <span>
      {index > 0 ? <br /> : null}
      {line}
    </span>
  ));
}
