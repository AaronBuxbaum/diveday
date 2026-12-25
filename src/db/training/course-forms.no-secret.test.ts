import { expect, it, vi } from "vitest";
import { courseFormDisplayDigest } from "./course-forms-sign";

vi.mock("@/lib/accounts/auth-secret", () => ({ authSecret: undefined }));

it("vouches for no form's words without the secret that signs them", () => {
  expect(() =>
    courseFormDisplayDigest({
      shopId: "shop",
      bookingId: "seat",
      formVersionId: "version",
      body: "Words",
      context: { shopName: "Reef", courseTitle: "Open Water", instructorNames: "" },
    }),
  ).toThrow("AUTH_SECRET is required");
});
