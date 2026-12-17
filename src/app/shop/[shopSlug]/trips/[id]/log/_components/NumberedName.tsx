/**
 * A roster row's number and the diver's name, as the departure log prints them: "01 Theo
 * Lindqvist".
 */
export function NumberedName({ number, name }: { number: number; name: string }) {
  return (
    <span className="flex gap-1 font-semibold">
      <span className="shrink-0 tabular-nums">{String(number).padStart(2, "0")}</span>{" "}
      <span className="min-w-0">{name}</span>
    </span>
  );
}
