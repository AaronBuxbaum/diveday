// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ChangeEvent, useActionState, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Select } from "./Select";

afterEach(cleanup);

const OPTIONS = ["cash", "card", "transfer"].map((value) => (
  <option key={value} value={value}>
    {value}
  </option>
));
const box = () => screen.getByRole("combobox");

/** A settings form: the server answers with what it now holds. */
function Saved({ save }: { save: (posted: string) => string }) {
  const [held, action] = useActionState(
    async (last: { value: string; times: number }, form: FormData) => ({
      value: save(String(form.get("method")) || last.value),
      times: last.times + 1,
    }),
    { value: "card", times: 0 },
  );
  return (
    <form action={action}>
      <Select name="method" aria-label="Method" defaultValue={held.value}>
        {OPTIONS}
      </Select>
      <button type="submit">Save</button>
      <p>saved {held.times}</p>
    </form>
  );
}

/** A form that holds the choice itself, and may clear it once it is answered. */
function Held({ clears = false }: { clears?: boolean }) {
  const [method, setMethod] = useState("card");
  const [times, action] = useActionState(async (last: number) => {
    if (clears) setMethod("card");
    return last + 1;
  }, 0);
  return (
    <form action={action}>
      <Select
        name="method"
        aria-label="Method"
        value={method}
        onChange={(event) => setMethod(event.target.value)}
      >
        {OPTIONS}
      </Select>
      <button type="submit">Save</button>
      <p>saved {times}</p>
    </form>
  );
}

async function saveWith(choice: string, times = 1) {
  const user = userEvent.setup();
  await user.selectOptions(box(), choice);
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText(`saved ${times}`);
}

describe("Select after a form action", () => {
  it("shows the value that was saved, save after save", async () => {
    render(<Saved save={(posted) => posted} />);
    await saveWith("transfer");
    expect(box()).toHaveValue("transfer");
    await saveWith("cash", 2);
    expect(box()).toHaveValue("cash");
  });

  it("shows what the server kept when it refused the choice", async () => {
    render(<Saved save={() => "card"} />);
    await saveWith("transfer");
    expect(box()).toHaveValue("card");
  });

  it("shows the choice its form still holds", async () => {
    render(<Held />);
    await saveWith("transfer");
    expect(box()).toHaveValue("transfer");
  });

  it("shows the choice its form moved to with the answer", async () => {
    render(<Held clears />);
    await saveWith("transfer");
    expect(box()).toHaveValue("card");
  });
});

describe("Select outside a save", () => {
  it("never replaces a choice in progress when the page refreshes under it", async () => {
    const field = (saved: string) => (
      <Select aria-label="Method" defaultValue={saved}>
        {OPTIONS}
      </Select>
    );
    const { rerender } = render(field("cash"));
    await userEvent.setup().selectOptions(box(), "transfer");
    rerender(field("card"));
    expect(box()).toHaveValue("transfer");
  });

  it("opens on its first option when it is given none, and hands out its element", () => {
    const seen: (HTMLSelectElement | null)[] = [];
    render(
      <Select
        aria-label="Method"
        ref={(element) => {
          seen.push(element);
        }}
      >
        {OPTIONS}
      </Select>,
    );
    expect(box()).toHaveValue("cash");
    expect(seen[0]).toBe(box());
  });

  it.each([true, false])(
    "keeps a choice made before the page woke up (held: %s)",
    async (holds) => {
      function Early() {
        const [held, setHeld] = useState("cash");
        const [, redraw] = useState(0);
        const choice = holds
          ? {
              value: held,
              onChange: (event: ChangeEvent<HTMLSelectElement>) => setHeld(event.target.value),
            }
          : { defaultValue: "cash" };
        return (
          <>
            <Select aria-label="Early" {...choice}>
              {OPTIONS}
            </Select>
            <button type="button" onClick={() => redraw((times) => times + 1)}>
              Redraw
            </button>
          </>
        );
      }
      const page = document.createElement("div");
      document.body.append(page);
      page.innerHTML = renderToString(<Early />);
      const early = screen.getByRole("combobox", { name: "Early" });
      fireEvent.change(early, { target: { value: "card" } });
      const root = await act(async () => hydrateRoot(page, <Early />));
      fireEvent.click(screen.getByRole("button", { name: "Redraw" }));
      const shown = early instanceof HTMLSelectElement ? early.value : null;
      act(() => root.unmount());
      page.remove();
      expect(shown).toBe("card");
    },
  );

  it("shows the held choice when a refusal draws the box afresh", async () => {
    const heard: string[] = [];
    function Refused() {
      const [tries, action] = useActionState(async (count: number) => count + 1, 0);
      return (
        <form action={action}>
          <Select
            key={tries}
            aria-label="Method"
            value="transfer"
            onChange={(event) => heard.push(event.target.value)}
          >
            {OPTIONS}
          </Select>
          <button type="submit">Send</button>
        </form>
      );
    }
    render(<Refused />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("combobox")).toHaveValue("transfer");
    expect(heard).toEqual([]);
  });

  it.each([
    ["held", { value: "ben", onChange: () => {} }],
    ["picked", {}],
  ])("asks again when a %s choice leaves the list", (_name, props) => {
    const crew = (names: string[]) => (
      <Select aria-label="Crew" {...props}>
        <option value="" disabled>
          Choose
        </option>
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </Select>
    );
    const { rerender } = render(crew(["ana", "ben"]));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "ben" } });
    rerender(crew(["ana"]));
    expect(screen.getByRole("combobox")).toHaveValue("");
    rerender(crew(["ana"]));
    expect(screen.getByRole("combobox")).toHaveValue("");
  });
});
