import { type RefObject, useCallback, useRef } from "react";

export function useSupersededRound({
  tenantSlugRef,
  getTenantRound,
  invalidateTenantLookup,
  verifyAgain,
}: {
  tenantSlugRef: RefObject<string | null>;
  getTenantRound: () => number | null;
  invalidateTenantLookup: () => void;
  verifyAgain: () => void;
}) {
  const checkedAgainRef = useRef(false);
  const onRoundSuperseded = useCallback(
    (shopSlug: string, syncRound: number | null): "verifying" | "waiting" => {
      if (tenantSlugRef.current !== shopSlug || getTenantRound() !== syncRound) return "verifying";
      invalidateTenantLookup();
      if (checkedAgainRef.current) return "waiting";
      checkedAgainRef.current = true;
      verifyAgain();
      return "verifying";
    },
    [tenantSlugRef, getTenantRound, invalidateTenantLookup, verifyAgain],
  );
  const onRoundLanded = useCallback(() => {
    checkedAgainRef.current = false;
  }, []);
  return { onRoundSuperseded, onRoundLanded };
}
