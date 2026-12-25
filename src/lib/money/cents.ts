export function centsOrZero(cents: number | null | undefined): number {
  return typeof cents === "number" ? cents : 0;
}
