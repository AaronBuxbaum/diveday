import { describe, expect, it } from "vitest";
import { emptyCart, type RentalCartEvent, rentalCartReducer } from "./rental-cart";

function cartAfter(...events: RentalCartEvent[]) {
  return events.reduce(rentalCartReducer, emptyCart("120"));
}

describe("rentalCartReducer", () => {
  it("keeps what was typed against a unit that is put back and picked again", () => {
    const pick: RentalCartEvent = { type: "toggled", id: "u1" };
    const cart = cartAfter(pick, { type: "priced", id: "u1", price: "9" }, pick);
    expect(cart.ids).toEqual([]);
    expect(rentalCartReducer(cart, pick)).toMatchObject({ ids: ["u1"], prices: { u1: "9" } });
  });

  it("confirms a unit once", () => {
    const on: RentalCartEvent = { type: "confirmed", id: "u1", on: true };
    expect(cartAfter(on, on).confirmed).toEqual(["u1"]);
    expect(cartAfter(on, { ...on, on: false }).confirmed).toEqual([]);
  });

  it("restores a refused bill, asking again for a gas no longer offered", () => {
    const cart = cartAfter(
      { type: "paymentChosen", payment: "invoice" },
      {
        type: "restored",
        kept: { ids: ["t1", "t2"], prices: {}, fills: { t1: "21", t2: "36" }, confirmed: [] },
        fillValues: ["", "21", "32"],
      },
    );
    expect(cart.fills).toEqual({ t1: "21", t2: "" });
    expect(cart).toMatchObject({ setFigure: "120", payment: "invoice" });
  });
});
