// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import en from "@/i18n/locales/en-US/diver.json";
import { RegisterForm } from "./RegisterForm";

it("keeps the agency a diver picked on a slow phone when they go on to the level", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const drawn = (
    <DiverIntlProvider
      locale="en-US"
      timeZone="America/New_York"
      namespaces={["register", "common", "course"]}
    >
      <RegisterForm action={vi.fn()} shopName="Blue Mantis" />
    </DiverIntlProvider>
  );
  page.innerHTML = renderToString(drawn);
  const agency = screen.getByLabelText<HTMLSelectElement>(en.register.agencyLabel);
  fireEvent.change(agency, { target: { value: "ssi" } });
  const root = await act(async () => hydrateRoot(page, drawn));
  const awake = agency.value;
  fireEvent.change(screen.getByLabelText(en.register.levelLabel), {
    target: { value: "rescue" },
  });
  const later = agency.value;
  act(() => root.unmount());
  page.remove();
  expect(awake).toBe("ssi");
  expect(later).toBe("ssi");
});
