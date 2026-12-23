import type { getDb } from "@/db/client";
import type { CarriedPreparation as CarriedPreparationItem } from "@/features/boarding/carried-preparation";
import { carriedPreparationForDiver } from "@/features/boarding/ready";
import { type ReadySeatData, seatOwnerFacts } from "@/features/boarding/ready-page";
import type { DiverMessageKey, DiverTranslator } from "@/i18n/messages";

/**
 * **What survived a day that did not happen**. A blown-out departure leaves this diver on a
 * terminal card, holding a link to a boat that is not going. **Show-only, by the owner's ruling on
 * the ticket**: no offer, no automatic rebooking, no notification.
 */
export async function CarriedPreparation({
  db,
  data,
  t,
}: {
  db: Awaited<ReturnType<typeof getDb>>;
  data: ReadySeatData;
  t: DiverTranslator;
}) {
  // What the shop holds belongs to the matched diver record, and a held seat's
  // link may be someone else's.
  const diver = seatOwnerFacts(data);
  if (!diver) return null;
  const carried = await carriedPreparationForDiver(db, {
    shopId: data.shop.id,
    personId: data.person.id,
    hasRentalFit: diver.rentalFit !== null,
  });
  if (carried.length === 0) return null;
  return (
    <div className="text-sm">
      <p className="font-medium">{t("ready.carriedHeading")}</p>
      <ul className="mt-1 text-muted">
        {carried.map((item) => (
          <li key={item}>{t(CARRIED_KEY[item])}</li>
        ))}
      </ul>
    </div>
  );
}

/** One message key per thing the shop still holds — codes in, words here. */
const CARRIED_KEY: Record<CarriedPreparationItem, DiverMessageKey> = {
  waiver: "ready.carriedWaiver",
  certification: "ready.carriedCertification",
  fit: "ready.carriedFit",
};
