/**
 * Preserve line boundaries in multi-record offline notices while keeping
 * their surrounding live status region.
 */
export function StatusMessage({ message }: { message: string }) {
  return message.split("\n").map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed split of one string; its order never changes
    <span key={index}>
      {index > 0 ? <br /> : null}
      {line}
    </span>
  ));
}
