// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Role, STAFF_ROLES } from "@/lib/accounts/authz";
import { HomeScreenInstallSlot } from "./HomeScreenInstallSlot";

vi.mock("./HomeScreenInstall", () => ({
  HomeScreenInstall: () => <aside>install card</aside>,
}));
afterEach(cleanup);
describe("the manifest's role gate", () => {
  it.each(STAFF_ROLES)("offers the device convenience to %s", (role) => {
    render(<HomeScreenInstallSlot roles={[role]} />);
    expect(screen.getByText("install card")).toBeVisible();
  });
  it.each([{ roles: [] }, { roles: ["diver"] }] satisfies { roles: Role[] }[])(
    "offers nothing without a staff role ($roles)",
    ({ roles }) => {
      render(<HomeScreenInstallSlot roles={roles} />);
      expect(screen.queryByText("install card")).not.toBeInTheDocument();
    },
  );
});
