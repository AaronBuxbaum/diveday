/** How often this mount has learned which shop is signed in, and how often it had to ask again. */
export type TenantVerification = {
  verifiedRevision: number;
  changeRevision: number;
  /** A sync found another shop signed in: the roster is hidden until a shop is verified. */
  changePending: boolean;
};

export type TenantVerificationEvent = "verified" | "changed" | "ask-again";

export const TENANT_UNVERIFIED: TenantVerification = {
  verifiedRevision: 0,
  changeRevision: 0,
  changePending: false,
};

export function tenantVerificationReducer(
  state: TenantVerification,
  event: TenantVerificationEvent,
): TenantVerification {
  switch (event) {
    case "verified":
      return { ...state, verifiedRevision: state.verifiedRevision + 1, changePending: false };
    case "changed":
      return { ...state, changeRevision: state.changeRevision + 1, changePending: true };
    case "ask-again":
      return { ...state, changeRevision: state.changeRevision + 1 };
  }
}
