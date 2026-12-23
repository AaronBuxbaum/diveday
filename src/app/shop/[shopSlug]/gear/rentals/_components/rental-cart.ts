import type { RentalPayment } from "../rental-form";

/** The bill being written: what was picked, and every figure and choice typed against a pick. */
export type RentalCart = {
  ids: readonly string[];
  prices: Readonly<Record<string, string>>;
  fills: Readonly<Record<string, string>>;
  confirmed: readonly string[];
  setFigure: string;
  payment: RentalPayment | null;
};

export type RentalCartEvent =
  | { type: "toggled"; id: string }
  | { type: "priced"; id: string; price: string }
  | { type: "filled"; id: string; fill: string }
  | { type: "confirmed"; id: string; on: boolean }
  | { type: "setPriced"; figure: string }
  | { type: "paymentChosen"; payment: RentalPayment }
  | {
      type: "restored";
      kept: Pick<RentalCart, "ids" | "prices" | "fills" | "confirmed"> & {
        setFigure?: string;
        payment?: RentalPayment;
      };
      fillValues: readonly string[];
    };

export function emptyCart(setPrice: string | null): RentalCart {
  return {
    ids: [],
    prices: {},
    fills: {},
    confirmed: [],
    setFigure: setPrice ?? "",
    payment: null,
  };
}

function toggled(ids: readonly string[], id: string): readonly string[] {
  return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
}

export function rentalCartReducer(cart: RentalCart, event: RentalCartEvent): RentalCart {
  switch (event.type) {
    case "toggled":
      return { ...cart, ids: toggled(cart.ids, event.id) };
    case "priced":
      return { ...cart, prices: { ...cart.prices, [event.id]: event.price } };
    case "filled":
      return { ...cart, fills: { ...cart.fills, [event.id]: event.fill } };
    case "confirmed":
      return cart.confirmed.includes(event.id) === event.on
        ? cart
        : { ...cart, confirmed: toggled(cart.confirmed, event.id) };
    case "setPriced":
      return { ...cart, setFigure: event.figure };
    case "paymentChosen":
      return { ...cart, payment: event.payment };
    case "restored": {
      const { kept, fillValues } = event;
      return {
        ids: kept.ids,
        prices: kept.prices,
        confirmed: kept.confirmed,
        // A gas the shop no longer offers is asked for again.
        fills: Object.fromEntries(
          Object.entries(kept.fills).map(([id, fill]) => [
            id,
            fillValues.includes(fill) ? fill : "",
          ]),
        ),
        setFigure: kept.setFigure ?? cart.setFigure,
        payment: kept.payment ?? cart.payment,
      };
    }
  }
}
