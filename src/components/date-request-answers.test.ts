import { describe, expect, it } from "vitest";
import { givenAnswers, groupRequestFields, missingAnswers } from "./date-request-answers";

function answers(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

describe("missingAnswers", () => {
  it("names every gap at once", () => {
    expect(missingAnswers(answers({}), true)).toEqual(["interest", "contact"]);
  });

  it("reads spaces as nothing said", () => {
    expect(missingAnswers(answers({ interest: "  ", email: " " }), true)).toEqual([
      "interest",
      "contact",
    ]);
  });

  it("asks for no interest where the page already names one", () => {
    expect(missingAnswers(answers({ email: "a@example.com" }), false)).toEqual([]);
  });

  it("takes a phone in place of an email", () => {
    expect(missingAnswers(answers({ interest: "Wrecks", phone: "305" }), true)).toEqual([]);
  });
});

it("sends only the answers that were given", () => {
  const given = givenAnswers(answers({ name: "", email: "a@example.com", divers: "1" }));
  expect([...given.keys()]).toEqual(["email", "divers"]);
});

describe("groupRequestFields", () => {
  it("prefills the departure, day, party and charter", () => {
    expect(groupRequestFields("?groupTrip=Reef&groupDate=2026-11-21&groupSize=8", true)).toEqual({
      interest: "Reef",
      preferredDate: "2026-11-21",
      divers: "8",
      charter: "true",
    });
  });

  it("drops a day or a party size it cannot read, and offers no charter", () => {
    expect(groupRequestFields("?groupTrip=Reef&groupDate=soon&groupSize=0", false)).toEqual({
      interest: "Reef",
    });
  });

  it("prefills nothing without a departure", () => {
    expect(groupRequestFields("?groupDate=2026-11-21", true)).toBeNull();
  });
});
