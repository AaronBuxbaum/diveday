// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo, router } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { ArrivalSearch } from "./ArrivalSearch";

const staff = staffTranslator("en-US");

beforeEach(() => navigateTo("/shop/blue-mantis"));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("ArrivalSearch", () => {
  it("applies a typed query after a short idle period", () => {
    vi.useFakeTimers();
    renderStaff(<ArrivalSearch query="" />);

    fireEvent.input(screen.getByRole("searchbox", { name: staff("shopHome.arrivals.label") }), {
      target: { value: "not-a-real-diver" },
    });

    expect(router.replace).not.toHaveBeenCalled();
    vi.advanceTimersByTime(299);
    expect(router.replace).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(router.replace).toHaveBeenCalledWith("/shop/blue-mantis?q=not-a-real-diver", {
      scroll: false,
    });
  });

  it("clears the lookup at once when the box is emptied", () => {
    renderStaff(<ArrivalSearch query="Nadia" />);
    fireEvent.input(screen.getByRole("searchbox", { name: staff("shopHome.arrivals.label") }), {
      target: { value: "" },
    });
    expect(router.replace).toHaveBeenLastCalledWith("/shop/blue-mantis", { scroll: false });
  });

  /** The arrival lookup opens ready for a name or scanner. */
  it("takes focus on arrival", () => {
    renderStaff(<ArrivalSearch query="" />);
    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: staff("shopHome.arrivals.label") }),
    );
  });
  it("leaves focus alone while the booking panel is open", () => {
    renderStaff(
      <>
        <section id="call-panel">Add a booking</section>
        <ArrivalSearch query="" />
      </>,
    );
    expect(document.activeElement).toBe(document.body);
  });
  it("leaves focus alone while the requested booking panel is still streaming", () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, "", "/shop/blue-mantis?call=1");
    try {
      renderStaff(<ArrivalSearch query="" />);
      expect(document.activeElement).toBe(document.body);
    } finally {
      window.history.replaceState({}, "", originalUrl);
    }
  });
  it("does not steal focus from a control used before arrival search hydrates", () => {
    const link = document.createElement("a");
    link.href = "#departure";
    link.textContent = "Open departure";
    document.body.append(link);
    link.focus();
    try {
      renderStaff(<ArrivalSearch query="" />);
      expect(document.activeElement).toBe(link);
    } finally {
      link.remove();
    }
  });

  it("takes over the route heading's default focus on client navigation", () => {
    const { rerender } = renderStaff(
      <main>
        <h1 tabIndex={-1}>Today</h1>
      </main>,
    );
    screen.getByRole("heading", { name: "Today" }).focus();
    rerender(
      <main>
        <h1 tabIndex={-1}>Today</h1>
        <ArrivalSearch query="" />
      </main>,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: staff("shopHome.arrivals.label") }),
    );
  });
});
