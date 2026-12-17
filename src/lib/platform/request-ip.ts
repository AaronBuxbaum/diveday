import { headers } from "next/headers";

export type HeaderGetter = { get(name: string): string | null };

/**
 * Best-effort caller IP, for rate-limit bucketing only, never an authorization or redirect
 * decision. Vercel (ADR 20260718-vercel-hosting) overwrites `x-forwarded-for`; `x-vercel-forwarded-for`
 * is checked first because it survives a proxy in front of Vercel. Null is one shared bucket.
 */
export async function clientIp(source: HeaderGetter | null = null): Promise<string | null> {
  const list = source ?? (await headers());
  for (const name of ["x-vercel-forwarded-for", "x-forwarded-for", "x-real-ip"]) {
    const value = list.get(name);
    if (!value) continue;
    const first = value.split(",")[0]?.trim();
    if (first) return first;
  }
  return null;
}
