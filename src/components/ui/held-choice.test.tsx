// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { heldChoice } from "./held-choice";

afterEach(cleanup);

function Choices({ type }: { type: "radio" | "checkbox" }) {
  const [picked, setPicked] = useState("one");
  return (
    <form action={async () => {}}>
      {["one", "two"].map((value) => (
        <input
          key={value}
          type={type}
          name="choice"
          aria-label={value}
          ref={heldChoice(picked === value)}
          checked={picked === value}
          onChange={() => setPicked(value)}
        />
      ))}
      <button type="submit">Send</button>
    </form>
  );
}

describe("heldChoice", () => {
  it.each(["radio", "checkbox"] as const)(
    "leaves the held %s ticked after the action",
    async (type) => {
      const user = userEvent.setup();
      render(<Choices type={type} />);
      await user.click(screen.getByRole(type, { name: "two" }));
      await user.click(screen.getByRole("button", { name: "Send" }));
      expect(screen.getByRole(type, { name: "two" })).toBeChecked();
      expect(screen.getByRole(type, { name: "one" })).not.toBeChecked();
    },
  );
});
