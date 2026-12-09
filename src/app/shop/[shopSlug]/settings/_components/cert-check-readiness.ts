import type {
  ExtensionHello,
  ExtensionPresence,
  PadiSession,
} from "@/lib/certifications/cert-check-extension";

/**
 * **What the Card checks row says the moment Settings loads**:
 * worked out from the marker the extension sets, its answer to `hello`
 * (version, agencies, and those whose site Chrome keeps it off) and, when the
 * shop's PADI switch is on, whether a PADI Pros' Site tab is signed in. Codes
 * and names only; the row writes the words.
 *
 * - `absent` / `outdated`: no copy here, or one DiveDay does not talk to.
 * - `asking`: a current copy, its answer not in yet.
 * - `silent`: a current copy that never answered (an extension Chrome updated
 *   under this page): a reload brings it back.
 * - `current`: the agencies a check can run with now, those Chrome keeps the
 *   extension off, and PADI's state (`off` when the shop's switch is off,
 *   `unknown` when the extension did not say).
 */
export type CertCheckReadiness =
  | { state: "absent" }
  | { state: "outdated"; version: string }
  | { state: "asking"; version: string }
  | { state: "silent"; version: string }
  | {
      state: "current";
      version: string;
      ready: string[];
      blocked: string[];
      padi: PadiSession | "off" | "unknown";
    };

export function certCheckReadiness(input: {
  presence: ExtensionPresence;
  /** `undefined` while asking; `null` when nothing answered. */
  hello: ExtensionHello | null | undefined;
  /** `undefined` while asking (or not asked); `null` when nothing answered. */
  padi: PadiSession | null | undefined;
  padiOn: boolean;
  /** The agencies the row names, in its order, PADI aside. */
  agencies: readonly { key: string; name: string }[];
}): CertCheckReadiness {
  const { presence, hello } = input;
  if (presence.state === "absent") return { state: "absent" };
  if (presence.state === "outdated") return { state: "outdated", version: presence.version };
  if (hello === undefined) return { state: "asking", version: presence.version };
  if (hello === null) return { state: "silent", version: presence.version };
  const listed = input.agencies.filter((agency) => hello.agencies.includes(agency.key));
  const isBlocked = (key: string) => hello.blocked.includes(key);
  return {
    state: "current",
    version: hello.version,
    ready: listed.filter((agency) => !isBlocked(agency.key)).map((agency) => agency.name),
    blocked: listed.filter((agency) => isBlocked(agency.key)).map((agency) => agency.name),
    padi: !input.padiOn ? "off" : (input.padi ?? "unknown"),
  };
}
