/** State for the Today queue's one-tap "resend invoice" control. */
export type InvoiceResendState =
  | { status: "idle" }
  | { status: "sent" }
  | {
      status: "error";
      reason: "not_found" | "not_open" | "not_configured" | "failed" | "rate_limited";
    };

export const IDLE_INVOICE_RESEND_STATE: InvoiceResendState = { status: "idle" };
