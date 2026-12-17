/** The `?agency=` a diver asked for, as one lowercase word or nothing. */
export function requestedAgencyFrom(raw: string | string[] | undefined): string | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const text = first?.trim().toLowerCase();
  return text || undefined;
}
