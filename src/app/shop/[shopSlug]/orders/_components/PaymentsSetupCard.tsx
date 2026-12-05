import { PaymentsConnectCta } from "@/components/PaymentsConnectCta";
import { SectionCard } from "@/components/ui/card";

/** Setup card above the ledger; rendered only for readers allowed to manage payment settings. */
export function PaymentsSetupCard({
  shopSlug,
  title,
  body,
  connectLabel,
}: {
  shopSlug: string;
  title: string;
  body: string;
  connectLabel: string;
}) {
  return (
    <SectionCard
      title={title}
      description={body}
      className="mb-6"
      actions={<PaymentsConnectCta shopSlug={shopSlug} label={connectLabel} />}
    />
  );
}
