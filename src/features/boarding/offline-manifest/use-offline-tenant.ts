import { useCallback, useRef, useState } from "react";
import { beginOfflineTenantVerificationRound } from "@/features/boarding/offline";
import { fetchOfflineManifestIdentity } from "@/lib/boarding/offline-manifest-identity";

/** Which shop this browser is signed in as, asked once per round and shared by every caller. */
export function useOfflineTenant() {
  /** Cached for this mount: the cheap check for a Board tap. */
  const tenantSlugRef = useRef<string | null>(null);
  /** One in-flight lookup, so the purge and the reconcile never act on two different answers. */
  const tenantLookupRef = useRef<Promise<string | null> | null>(null);
  const tenantLookupRevisionRef = useRef(Symbol());
  const tenantRoundRef = useRef<number | null>(null);
  /** A 401, not a missing answer: queued roll call waits on a sign-in. Cleared once a shop answers. */
  const [signedOut, setSignedOut] = useState(false);
  const signedOutRef = useRef(false);
  const noteSignedOut = useCallback((value: boolean) => {
    signedOutRef.current = value;
    setSignedOut(value);
  }, []);

  const resolveTenant = useCallback(async (): Promise<string | null> => {
    if (tenantSlugRef.current) return tenantSlugRef.current;
    const revision = tenantLookupRevisionRef.current;
    tenantLookupRef.current ??= (async () => {
      const round = await beginOfflineTenantVerificationRound();
      if (revision !== tenantLookupRevisionRef.current) return null;
      tenantRoundRef.current = round;
      const identity = await fetchOfflineManifestIdentity();
      if (identity) noteSignedOut("signedOut" in identity);
      return identity && "shopSlug" in identity ? identity.shopSlug : null;
    })().finally(() => {
      if (revision === tenantLookupRevisionRef.current) tenantLookupRef.current = null;
    });
    const slug = await tenantLookupRef.current;
    if (revision !== tenantLookupRevisionRef.current) return null;
    tenantSlugRef.current = slug;
    return slug;
  }, [noteSignedOut]);

  const invalidateTenantLookup = useCallback(() => {
    tenantLookupRevisionRef.current = Symbol();
    tenantLookupRef.current = null;
    tenantRoundRef.current = null;
    tenantSlugRef.current = null;
  }, []);

  const getTenantRound = useCallback(() => tenantRoundRef.current, []);

  return {
    tenantSlugRef,
    getTenantRound,
    resolveTenant,
    invalidateTenantLookup,
    signedOut,
    signedOutRef,
    noteSignedOut,
  };
}
