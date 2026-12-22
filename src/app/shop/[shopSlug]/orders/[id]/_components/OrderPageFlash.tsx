import { FlashParams } from "@/components/FlashParams";
import { uuidParam } from "@/lib/platform/uuid";
import { ClearCreatedInvoice } from "../../_components/ClearCreatedInvoice";

export function OrderPageFlash({ scope, receipt }: { scope: string; receipt: string | undefined }) {
  const completion = uuidParam(receipt);
  return (
    <>
      <FlashParams params={["notice", "invoiceCreated"]} />
      {completion ? <ClearCreatedInvoice scope={scope} receipt={completion} /> : null}
    </>
  );
}
