import { type Requirement, requirementOrNull, unionRequirements } from "@/lib/waivers/requirement";
/**
 * Anything that can demand cards of a diver: a trip's own requirement row, a
 * dive site's inherent gate, or the running total of several of them folded
 * together. One shape — {@link Requirement}, `./requirement.ts` — is what lets
 * a single fold compose them all; these are the readiness engine's names for
 * it, so its callers say which role a requirement plays.
 */
export type CertRequirementSource = Requirement;

/** A dive site's inherent cert gate, composed into every trip that visits it. */
export type SiteCertRequirement = Requirement;

/**
 * The single gate a trip's *whole* itinerary imposes: every site it visits
 * folded into one requirement — the strictest level, the union of specialties,
 * nitrox if any one of them wants it. The naive version reads only the primary
 * site, which goes quiet on exactly the two-tank day where dive two is the one
 * that needs the card (the same failure `getTripMaxDepthMeters` already fixed
 * for the depth advisory).
 *
 * Null when no visited site demands anything, so callers keep treating "no site
 * requirement" as absent rather than as an empty gate.
 */
export function combineSiteRequirements(
  sites: readonly SiteCertRequirement[],
): SiteCertRequirement | null {
  return requirementOrNull(unionRequirements(...sites));
}
