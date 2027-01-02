import { z } from "zod";
import { mustExist } from "../../src/lib/platform/must-exist";

const trustConditionsShape = z.record(
  z.string(),
  z.record(z.string(), z.union([z.string(), z.array(z.string())])),
);
export type TrustConditions = z.output<typeof trustConditionsShape>;
const trustDocument = z.object({
  Statement: z.array(z.object({ Condition: trustConditionsShape })),
});

function globMatches(pattern: string, value: string) {
  const source = pattern
    .split("")
    .map((char) => {
      if (char === "*") return ".*";
      if (char === "?") return ".";
      return char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`).test(value);
}

/**
 * Whether a token with these claims satisfies every condition, the way STS reads
 * `StringEquals` (exact) and `StringLike` (`*` and `?` globs) over GitHub's claims.
 * An operator this does not know fails the test rather than passing silently.
 */
export function admits(conditions: TrustConditions, claims: Record<string, string>) {
  return Object.entries(conditions).every(([operator, keys]) =>
    Object.entries(keys).every(([key, expected]) => {
      const claim = claims[key.replace("token.actions.githubusercontent.com:", "")];
      if (claim === undefined) return false;
      const values = [expected].flat();
      if (operator === "StringEquals") return values.includes(claim);
      if (operator === "StringLike") return values.some((pattern) => globMatches(pattern, claim));
      throw new Error(`unexpected trust operator ${operator}`);
    }),
  );
}

/** The conditions of a role that one trust statement admits. */
export function trustConditionsOf(assumeRolePolicy: unknown): TrustConditions {
  const [statement, ...others] = trustDocument.parse(assumeRolePolicy).Statement;
  if (others.length > 0) throw new Error("the role is trusted by more than one statement");
  return mustExist(statement, "the trust statement").Condition;
}
