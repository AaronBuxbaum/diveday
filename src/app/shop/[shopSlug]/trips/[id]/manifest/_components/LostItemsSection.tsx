import { lostItemRowAction, recordLostItemAction } from "@/app/actions/lost-items";
import { LazyLostItemRow } from "@/app/shop/[shopSlug]/_components/lost-found/LazyLostItemRow";
import { LostItemForm } from "@/app/shop/[shopSlug]/_components/lost-found/LostItemForm";
import { SectionCard } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { listTripLostItems } from "@/features/day/lost-items";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * **Left aboard** (batch 4, J2), on the Boat tab: what the crew found after
 * the departure, and the form to add to it. Drawn from "Heading in"
 * (`leftAboardOpen`), or whenever something is already recorded.
 */
export async function LostItemsSection({
  t,
  locale,
  timeZone,
  shopId,
  tripId,
  open,
  seats,
  paper = false,
}: {
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  shopId: string;
  tripId: string;
  /** The crew is heading in, or the departure is back (`leftAboardOpen`). */
  open: boolean;
  seats: { bookingId: string; name: string }[];
  /** The packet's paper: the items found, read-only, and nothing when none were. */
  paper?: boolean;
}) {
  const items = await listTripLostItems(await getDb(), shopId, tripId);
  if (paper ? items.length === 0 : !open && items.length === 0) return null;
  const rowAction = lostItemRowAction.bind(null, tripId);
  return (
    <SectionCard
      id="found-aboard"
      className="scroll-mt-24"
      title={t("desk.lostFound.heading")}
      description={t("desk.lostFound.lead")}
    >
      <StaffIntlProvider
        locale={locale}
        timeZone={timeZone}
        namespaces={["desk.lostFound", "shared.shopSections.more", "words.busy.recording"]}
      >
        {items.length > 0 ? (
          <ul className="mb-4 divide-y divide-border">
            {items.map((item) => (
              <LazyLostItemRow key={item.id} item={item} action={rowAction} paper={paper} />
            ))}
          </ul>
        ) : null}
        {paper ? null : (
          <LostItemForm action={recordLostItemAction.bind(null, tripId)} seats={seats} />
        )}
      </StaffIntlProvider>
    </SectionCard>
  );
}
