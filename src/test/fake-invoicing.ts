import type { InvoicingProvider } from "@/lib/money/payments/invoicing";

function unscripted(call: string) {
  return async (): Promise<never> => {
    throw new Error(`the code under test called ${call}, which this test did not script`);
  };
}

export function fakeInvoicing(overrides: Partial<InvoicingProvider> = {}): InvoicingProvider {
  return {
    createInvoice: unscripted("createInvoice"),
    voidInvoice: unscripted("voidInvoice"),
    markInvoicePaidOutOfBand: unscripted("markInvoicePaidOutOfBand"),
    resendInvoice: unscripted("resendInvoice"),
    refundInvoice: unscripted("refundInvoice"),
    retrieveInvoice: unscripted("retrieveInvoice"),
    ...overrides,
  };
}
