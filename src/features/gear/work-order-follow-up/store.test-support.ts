import type { AppDb } from "@/db/client";
import {
  addCustomerGearItem,
  createWorkOrder,
  recordWorkOrder,
  setWorkOrderStatus,
} from "@/features/gear/work-orders";
import { createDiver } from "@/features/people/divers";
import type {
  CreateInvoiceRequest,
  CreateInvoiceResult,
  InvoicingProvider,
} from "@/lib/money/payments/invoicing";

export function fakeInvoicing(): InvoicingProvider & { created: CreateInvoiceRequest[] } {
  const created: CreateInvoiceRequest[] = [];
  return {
    created,
    async createInvoice(request): Promise<CreateInvoiceResult> {
      created.push(request);
      const n = created.length;
      return {
        status: "created",
        stripeCustomerId: `cus_wo_${n}`,
        stripeInvoiceId: `in_wo_${n}`,
        stripeStatus: "open",
        hostedInvoiceUrl: `https://invoice.stripe.com/i/in_wo_${n}`,
        invoicePdfUrl: null,
        totalCents: request.lineItems.reduce(
          (sum, item) => sum + item.quantity * item.unitAmountCents,
          0,
        ),
        taxCents: 0,
      };
    },
    async markInvoicePaidOutOfBand() {
      return { status: "paid" as const };
    },
    async voidInvoice() {
      return { status: "voided" };
    },
    async resendInvoice() {
      return { status: "sent" };
    },
    async refundInvoice() {
      return { status: "failed" };
    },
    async retrieveInvoice() {
      return { status: "failed" };
    },
  };
}

export async function diver(
  db: AppDb,
  shopId: string,
  fullName: string,
  contact: { email?: string | null; phone?: string | null } = {},
) {
  const person = await createDiver(db, {
    shopId,
    fullName,
    email:
      contact.email === undefined
        ? `${fullName.toLowerCase().replace(/[^a-z]+/g, "-")}@example.com`
        : (contact.email ?? undefined),
    phone: contact.phone ?? undefined,
  });
  if (!person) throw new Error("diver insert failed");
  return person;
}

export async function piece(
  db: AppDb,
  shopId: string,
  personId: string,
  input: {
    kind?: "regulator" | "tank" | "bcd";
    serviceDueOn?: string;
    inspectionDueOn?: string;
    hydroDueOn?: string;
  } = {},
) {
  const outcome = await addCustomerGearItem(db, {
    shopId,
    personId,
    kind: input.kind ?? "regulator",
    brandModel: "Apeks XTX200",
    serviceDueOn: input.serviceDueOn ?? "",
    inspectionDueOn: input.inspectionDueOn ?? "",
    hydroDueOn: input.hydroDueOn ?? "",
  });
  if (!outcome.ok) throw new Error(`piece refused: ${outcome.reason}`);
  return outcome.item;
}

export async function readyTicket(
  db: AppDb,
  { shopId, personId, pieceId }: { shopId: string; personId: string; pieceId: string },
) {
  const outcome = await createWorkOrder(db, {
    shopId,
    personId,
    customerGearItemIds: [pieceId],
    reportedProblem: "Free-flows at depth",
  });
  if (!outcome.ok) throw new Error(`ticket refused: ${outcome.reason}`);
  await recordWorkOrder(db, {
    shopId,
    workOrderId: outcome.workOrder.id,
    reportedProblem: "Free-flows at depth",
    technicianPersonId: null,
    workPerformed: "Serviced both stages and replaced the HP seat.",
  });
  const moved = await setWorkOrderStatus(db, {
    shopId,
    workOrderId: outcome.workOrder.id,
    status: "ready",
  });
  if (!moved.ok) throw new Error(`move refused: ${moved.reason}`);
  return outcome.workOrder;
}

export const LINES = [
  { kind: "other" as const, description: "O-ring kit", quantity: 2, unitAmountCents: 1250 },
  { kind: "other" as const, description: "Bench time (1.5)", quantity: 1, unitAmountCents: 9000 },
];
