import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { fieldOf } from "@/lib/platform/unknown-value";

/** Outbound requests for staff-typed URLs may reach public unicast only (SSRF). `publicOnlyLookup` is the socket's own resolver, so the checked address is the connected one and DNS rebinding cannot slip between check and connect. */

export type ResolvedAddress = { address: string; family: number };
export type ResolveHost = (hostname: string) => Promise<ResolvedAddress[]>;

/** So a caller can tell a refusal from a network failure. */
const PRIVATE_ADDRESS_ERROR_CODE = "EPRIVATEADDRESS";

export class PrivateAddressError extends Error {
  readonly code = PRIVATE_ADDRESS_ERROR_CODE;
  constructor() {
    super("The destination is not a public address");
    this.name = "PrivateAddressError";
  }
}

export function isPrivateAddressError(error: unknown): boolean {
  return fieldOf(error, "code") === PRIVATE_ADDRESS_ERROR_CODE;
}

/** `dns.lookup()` takes no `AbortSignal` and can hang past any request budget. */
const DNS_LOOKUP_TIMEOUT_MS = 5_000;

export async function resolveHost(hostname: string): Promise<ResolvedAddress[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      dnsLookup(hostname, { all: true }),
      new Promise<never>((_, reject) => {
        // allow-effects: over the limit when the rule was set
        timer = setTimeout(() => reject(new Error("DNS lookup timed out")), DNS_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Includes link-local cloud metadata (169.254.169.254) and CGNAT. */
function isUnsafeIPv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) {
    return true; // malformed — refuse rather than guess
  }
  const [a, b, c, d] = parts.map(Number);
  if (a === undefined || b === undefined || c === undefined || d === undefined) return true;
  if ([a, b, c, d].some((part) => part > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol assignments / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast (deprecated)
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast (224-239) + reserved (240-255)
  return false;
}

function parseIPv6(ip: string): number[] | null {
  let text = ip;
  const groups: number[] = [];
  // A trailing dotted quad ("::ffff:127.0.0.1") is the last two groups.
  const [, beforeQuad, quadText] = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/) ?? [];
  let tail: number[] = [];
  if (beforeQuad !== undefined && quadText !== undefined) {
    const [a, b, c, d] = quadText.split(".").map(Number);
    if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
    if ([a, b, c, d].some((part) => part > 255)) return null;
    tail = [(a << 8) | b, (c << 8) | d];
    text = beforeQuad.endsWith("::") ? beforeQuad : beforeQuad.slice(0, -1);
  }
  const halves = text.split("::");
  const [beforeGap, afterGap] = halves;
  if (beforeGap === undefined || halves.length > 2) return null;
  const parse = (half: string) => (half === "" ? [] : half.split(":"));
  const head = parse(beforeGap);
  const rest = afterGap === undefined ? [] : parse(afterGap);
  for (const group of [...head, ...rest]) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
  }
  const explicit = head.length + rest.length + tail.length;
  if (halves.length === 1 && explicit !== 8) return null;
  if (halves.length === 2 && explicit > 7) return null;
  groups.push(...head.map((group) => Number.parseInt(group, 16)));
  for (let i = explicit; i < 8; i++) groups.push(0);
  groups.push(...rest.map((group) => Number.parseInt(group, 16)), ...tail);
  return groups;
}

function embeddedIPv4(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** Outside global unicast (2000::/3), plus documentation ranges and 2001::/23. An embedded IPv4 (mapped, translated, NAT64, 6to4) is judged as IPv4. */
function isUnsafeIPv6(ip: string): boolean {
  const groups = parseIPv6(ip.split("%")[0] ?? "");
  if (!groups) return true; // malformed — refuse rather than guess
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (g0 === undefined || g1 === undefined || g2 === undefined) return true;
  if (g6 === undefined || g7 === undefined) return true;
  const zeroTo = (end: number) => groups.slice(0, end).every((group) => group === 0);
  // ::ffff:0:0/96 (mapped) and ::ffff:0:0:0/96 (translated).
  if (zeroTo(5) && g5 === 0xffff) return isUnsafeIPv4(embeddedIPv4(g6, g7));
  if (zeroTo(4) && g4 === 0xffff && g5 === 0) return isUnsafeIPv4(embeddedIPv4(g6, g7));
  // 64:ff9b::/96, the well-known NAT64 prefix.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isUnsafeIPv4(embeddedIPv4(g6, g7));
  }
  if ((g0 & 0xe000) !== 0x2000) return true; // not global unicast
  // 2001::/23 is protocol assignments (Teredo and the like); 2001:db8::/32 is documentation.
  if (g0 === 0x2001 && (g1 < 0x200 || g1 === 0xdb8)) return true;
  if (g0 === 0x3fff && g1 < 0x1000) return true; // documentation (3fff::/20)
  if (g0 === 0x2002) return isUnsafeIPv4(embeddedIPv4(g1, g2)); // 6to4
  return false;
}

/** Not an IP at all counts as unsafe. */
export function isUnsafeAddress(address: string): boolean {
  const bare = address.replace(/^\[(.*)\]$/, "$1");
  const family = isIP(bare.split("%")[0] ?? "");
  if (family === 4) return isUnsafeIPv4(bare);
  if (family === 6) return isUnsafeIPv6(bare);
  return true;
}

type LookupDecision =
  | { error: Error }
  | { all: ResolvedAddress[] }
  | { address: string; family: number };

function notFound(hostname: string): Error {
  return Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" });
}

function decide(
  hostname: string,
  answers: ResolvedAddress[],
  options: { family?: number | string; all?: boolean },
): LookupDecision {
  if (answers.length === 0) return { error: notFound(hostname) };
  if (answers.some(({ address }) => isUnsafeAddress(address))) {
    return { error: new PrivateAddressError() };
  }
  const family =
    options.family === 4 || options.family === "IPv4"
      ? 4
      : options.family === 6 || options.family === "IPv6"
        ? 6
        : 0;
  const wanted = family ? answers.filter((answer) => answer.family === family) : answers;
  const [first] = wanted;
  if (!first) return { error: notFound(hostname) };
  return options.all ? { all: wanted } : { address: first.address, family: first.family };
}

/**
 * One unsafe answer refuses the whole name, so the client cannot fall back onto it. Node skips `lookup` for a literal IP, so callers check literals (`publicOnlyFetch` does).
 * The callback runs on its own tick, like `dns.lookup`, so a throw inside `net` is not an unhandled rejection.
 */
export function publicOnlyLookup(resolve: ResolveHost = resolveHost): LookupFunction {
  return (hostname, options, callback) => {
    void resolve(hostname)
      .then(
        (answers) => decide(hostname, answers, options),
        (error: unknown): LookupDecision => ({
          error: error instanceof Error ? error : new Error(String(error)),
        }),
      )
      .then((decision) => {
        process.nextTick(() => {
          if ("error" in decision) callback(decision.error, "");
          else if ("all" in decision) callback(null, decision.all);
          else callback(null, decision.address, decision.family);
        });
      });
  };
}
