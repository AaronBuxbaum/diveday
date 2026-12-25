import { describe, expect, it } from "vitest";
import type { DiverProfile } from "@/features/people/diver-profile";
import { aDiverProfile } from "@/test/diver-profile";
import { canRaiseInvoiceFor } from "./invoice-door";

/**
 * **Two surfaces ask this, and a disagreement between them is the bug.**
 *
 * `DiverStory` asks it to decide whether "New invoice" renders at the foot of
 * the story; `buildDiverStatus` asks it to decide whether the ledger's
 * **Collect** row carries an act, because with no order raised that act's only
 * destination *is* that link. Before this predicate the story gated on three
 * facts and the ledger gated on none, so the ledger offered a fix whose target
 * the story had already removed.
 */
const diver = (person: Partial<DiverProfile["person"]> = {}) =>
  aDiverProfile({ person: { id: "person-1", fullName: "Grace Mensah", ...person } });

describe("whether a reader could raise an invoice at all", () => {
  it("says yes only when every fact says yes", () => {
    expect(canRaiseInvoiceFor(diver(), { canManageOrders: true, paymentsConnected: true })).toBe(
      true,
    );
  });

  it("says no to a reader the shop has not trusted with orders", () => {
    // The live `src/db/accounts/authz.ts` answer, which `orders?add=1` has always
    // enforced and the link asks too.
    expect(canRaiseInvoiceFor(diver(), { canManageOrders: false, paymentsConnected: true })).toBe(
      false,
    );
  });

  it("says no at a shop that cannot take money, however senior the reader", () => {
    // This half predates the permission one: with Stripe unconnected there has
    // never been a link, for anybody.
    expect(canRaiseInvoiceFor(diver(), { canManageOrders: true, paymentsConnected: false })).toBe(
      false,
    );
  });

  it("says no about a removed diver, who is not someone to bill", () => {
    expect(
      canRaiseInvoiceFor(diver({ deletedAt: new Date("2026-08-01T00:00:00.000Z") }), {
        canManageOrders: true,
        paymentsConnected: true,
      }),
    ).toBe(false);
  });

  /**
   * The one caller that cannot answer. `DiverStory`'s `offersInvoice: false`
   * arm types `canManageOrders` as `never` on purpose — a reading that never
   * looked the reader up has no honest answer to give — so `undefined` has to
   * mean no rather than throw or pass.
   */
  it("reads an unasked permission as no, never as yes", () => {
    expect(
      canRaiseInvoiceFor(diver(), { canManageOrders: undefined, paymentsConnected: true }),
    ).toBe(false);
  });
});
