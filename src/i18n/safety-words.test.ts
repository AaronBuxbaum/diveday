import { expect, it } from "vitest";
import { keysOf } from "@/lib/platform/typed-record";
import { staffTranslator } from "./staff-messages";

const SAFETY_WORDS = {
  "manifest.conflicts.missing": "Not back aboard",
  "manifest.conflicts.confirmMissing": "Confirm not back aboard",
  "manifest.conflicts.confirmAshore": "Confirm did not board",
  "manifest.notBackAboardListLabel": "Who is not back aboard",
  "manifest.notBackAboardActive": "Not back aboard",
  "manifest.summaryNotBackAboard": "Not back aboard",
  "manifest.deck.complete": "Everyone accounted for",
  "manifest.deck.savedAboard": "Aboard recorded",
  "shared.offlineManifest.list.expiredViewOnly": "Expired — view only",
  "shared.readiness.blockers.certificationMissing": "No certification is on file for this trip.",
} as const;

it("words the crew act on at the rail read exactly as written here", () => {
  const staff = staffTranslator("en-US");
  const keys = keysOf(SAFETY_WORDS);
  expect(Object.fromEntries(keys.map((key) => [key, staff(key)]))).toEqual(SAFETY_WORDS);
});
