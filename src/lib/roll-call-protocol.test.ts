import { expect, it } from "vitest";
import {
  ROLL_CALL_PROTOCOL_HEADER,
  ROLL_CALL_PROTOCOL_HEADERS,
  speaksRollCallProtocol,
} from "./roll-call-protocol";

it("speaks only the current roll-call protocol", () => {
  expect(speaksRollCallProtocol(undefined)).toBe(false);
  expect(speaksRollCallProtocol(new Request("http://localhost"))).toBe(false);
  expect(
    speaksRollCallProtocol(
      new Request("http://localhost", { headers: { [ROLL_CALL_PROTOCOL_HEADER]: "1" } }),
    ),
  ).toBe(false);
  expect(
    speaksRollCallProtocol(
      new Request("http://localhost", { headers: ROLL_CALL_PROTOCOL_HEADERS }),
    ),
  ).toBe(true);
});
