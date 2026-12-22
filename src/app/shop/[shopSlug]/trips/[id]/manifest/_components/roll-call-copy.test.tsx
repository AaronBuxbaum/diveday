// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { t } from "./diver-roll-call-test-fixtures";
import { rollCallRefusals } from "./roll-call-copy";

afterEach(cleanup);

it("links a diver's still-blocked refusal to that diver's own place on the Trip page", () => {
  render(<p>{rollCallRefusals(t, "blue-mantis", "trip-1", ["bk-7"]).blocked["bk-7"]}</p>);
  expect(screen.getByRole("link")).toHaveAttribute(
    "href",
    "/shop/blue-mantis/trips/trip-1#booking-bk-7",
  );
});
