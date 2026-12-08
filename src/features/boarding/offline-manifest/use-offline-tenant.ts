import { useCallback, useRef, useState } from "react";
import { beginOfflineTenantVerificationRound } from "@/features/boarding/offline";
import { fetchOfflineManifestIdentity } from "@/lib/boarding/offline-manifests";

/**
 * **Which shop this browser is signed in as**, asked of the server once per
 * round and shared by every caller on the page.
 */
export function useOfflineTenant() {
  /**
   * The server-verified tenant, cached for this mount. The purge effect below
   * refreshes it on load and on every reconnect; this is the cheap read for the
   * call sites that only need to *check* it (a captain tapping Board should not
   * pay for a request).
   */
  const tenantSlugRef = useRef<string | null>(null);
  /**
   * The in-flight lookup, so the purge effect and the branch effect below share
   * one request instead of racing two on every mount and every reconnect.
   * The endpoint is now identity-only rather
   * than the whole 48-hour roster, so a
   * duplicate costs far less than it did — but the dedupe stays: on a marina
   * connection each of these can sit for the full ten-second timeout, and two
   * of them can disagree, which would have the purge and the reconcile pass
   * acting on two different answers to "which shop is this".
   *
   * The lookup itself now lives in `src/lib/boarding/offline-manifests.ts`
   * (`fetchOfflineManifestIdentity`), shared with the service worker's own
   * flush pass — it asks the same tenant question for the same reason and must
   * not answer it differently.
   */
  const tenantLookupRef = useRef<Promise<string | null> | null>(null);
  // mutation-ok: only a change of revision is read, never its value
  const tenantLookupRevisionRef = useRef(0);
  const tenantRoundRef = useRef<number | null>(null);
  /**
   * The server said nobody is signed in on this browser (a 401, not a missing
   * answer): queued roll call waits on a sign-in, not on signal
   * (mobile-dock-04). Cleared the moment a shop answers.
   */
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
    // mutation-ok: the cache was empty to get here, so writing a null leaves it empty
    if (slug) tenantSlugRef.current = slug;
    return slug;
  }, [noteSignedOut]);

  const invalidateTenantLookup = useCallback(() => {
    // mutation-ok: only a change of revision is read, never its value
    tenantLookupRevisionRef.current += 1;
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
