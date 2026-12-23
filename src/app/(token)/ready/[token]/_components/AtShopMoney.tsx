import type { LiveReadyPage } from "@/features/boarding/ready-page";
import { type AtShopAsk, atShopMoneyLine, atShopRentalLines } from "./pay-step-lines";

export function AtShopMoney({
  data,
  ...asked
}: Omit<AtShopAsk, "currency"> & { data: LiveReadyPage }) {
  const ask = { ...asked, currency: data.shop.currency };
  const seatLine = atShopMoneyLine({ ...ask, data });
  if (!seatLine) return null;
  const rental = { ...data, rentalFit: data.diver.rentalFit };
  const rentalLines = atShopRentalLines({ ...ask, data: rental });
  return (
    <div className="mt-4 space-y-2 text-base text-muted">
      <p>{seatLine}</p>
      {rentalLines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
