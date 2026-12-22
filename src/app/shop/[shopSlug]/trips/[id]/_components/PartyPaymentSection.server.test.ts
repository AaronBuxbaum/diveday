import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { PartyPaymentSection } from "./PartyPaymentSection";
import type { PartyPreview } from "./roster-model";

vi.mock("./PaymentStatusControl", () => {
  const reference = (name: string) =>
    Object.defineProperties(
      () => {
        throw new Error(`Attempted to call ${name}() from the server`);
      },
      {
        $$typeof: { value: Symbol.for("react.client.reference") },
        $$id: { value: `PaymentStatusControl.tsx#${name}` },
      },
    );
  return {
    PaymentStatusControl: reference("PaymentStatusControl"),
    PAYMENT_METHOD_WORDS: reference("PAYMENT_METHOD_WORDS"),
    PAYMENT_STATUS_WORDS: reference("PAYMENT_STATUS_WORDS"),
  };
});

afterEach(() => vi.unstubAllEnvs());

const preview: PartyPreview = {
  leadBookingId: "lead-1",
  amountCents: 15_000,
  method: "cash",
  shares: [],
  unspentCents: 0,
  owedCents: 15_000,
};

function draw(shown: PartyPreview | null) {
  return JSON.stringify(
    PartyPaymentSection({
      bookingId: "lead-1",
      party: { seatCount: 2, owed: "$150.00", currency: "usd", locale: "en-US", preview: shown },
      previewAction: () => {},
      confirmAction: () => {},
      t: staffTranslator("en-US"),
    }),
  );
}

it("draws the party payment's Cash, Card and Other on the server", () => {
  const drawn = draw(null);
  for (const word of ["Cash", "Card", "Other"]) expect(drawn).toContain(`"children":"${word}"`);
});

it("still draws in production, where a missing message is swallowed", () => {
  vi.stubEnv("NODE_ENV", "production");
  expect(() => draw(null)).not.toThrow();
});

it.each([
  ["en-US", "cash", "in cash"],
  ["en-US", "card", "by card"],
  ["es-ES", "cash", "en efectivo"],
] as const)("the %s split heading names a %s payment", (locale, method, words) => {
  const drawn = JSON.stringify(
    PartyPaymentSection({
      bookingId: "lead-1",
      party: {
        seatCount: 2,
        owed: "$150.00",
        currency: "usd",
        locale,
        preview: { ...preview, method },
      },
      previewAction: () => {},
      confirmAction: () => {},
      t: staffTranslator(locale),
    }),
  );
  expect(drawn).toContain(words);
});
