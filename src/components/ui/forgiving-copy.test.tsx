// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { ForgivingInput } from "./ForgivingInput";
import { forgivingCopy } from "./forgiving-copy";

afterEach(cleanup);

describe("forgivingCopy", () => {
  it.each(["en-US", "es-ES"])("shows what was typed inside the %s words", async (locale) => {
    const user = userEvent.setup();
    const copy = forgivingCopy(staffTranslator(locale));
    render(
      <ForgivingInput
        kind="name"
        name="name"
        aria-label="Name"
        locale={locale}
        copy={copy}
        className=""
      />,
    );
    await user.type(screen.getByRole("textbox", { name: "Name" }), "ANA RUIZ");
    expect(copy.typedAs).toContain("{raw}");
    expect(
      screen.getByText(copy.typedAs.replace("{raw}", "ANA RUIZ"), { exact: false }),
    ).toBeInTheDocument();
  });
});
