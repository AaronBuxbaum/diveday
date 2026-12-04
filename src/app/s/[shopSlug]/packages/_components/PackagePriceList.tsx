import { ShopContactLinks } from "@/components/ShopContactLinks";
import type { PackageOffer } from "./PackagePurchaseForm";

/**
 * The packages as a price list, for a shop that cannot take a card online
 * (diver-public-05): the same cards the Buy form offers, and how to buy one
 * from the shop itself, said before the diver types anything.
 */
export function PackagePriceList({
  offers,
  howToBuy,
  contact,
}: {
  offers: readonly PackageOffer[];
  howToBuy: string;
  contact: { phone: string | null; email: string | null };
}) {
  const sharedTankNote = offers.every((offer) => offer.tankNote === offers[0]?.tankNote)
    ? offers[0]?.tankNote
    : undefined;
  return (
    <div className="flex flex-col gap-6">
      <ul className="flex flex-col gap-2">
        {offers.map((offer) => (
          <li
            key={offer.id}
            className="flex items-start justify-between gap-4 rounded-xl border border-border bg-surface px-4 py-3"
          >
            <div>
              <p className="font-semibold">{offer.name}</p>
              <ul className="mt-1 text-muted">
                {offer.facts.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
              {sharedTankNote ? null : <p className="mt-1 text-sm text-muted">{offer.tankNote}</p>}
            </div>
            <span className="font-semibold tabular-nums">{offer.priceText}</span>
          </li>
        ))}
      </ul>
      {sharedTankNote ? <p className="text-sm text-muted">{sharedTankNote}</p> : null}
      <p className="flex flex-wrap items-baseline gap-x-2">
        {howToBuy}
        <ShopContactLinks phone={contact.phone} email={contact.email} />
      </p>
    </div>
  );
}
