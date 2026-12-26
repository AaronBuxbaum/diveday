// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callArgs } from "@/test/mock-calls";
import { serverMarkup, wake } from "@/test/server-markup";
import { buttonClass } from "./button";
import { InlineConfirm } from "./InlineConfirm";

afterEach(() => {
  cleanup();
});

/** Renders inside a real <form> — InlineConfirm's confirm button is a real submit, guarded by this. */
function renderInForm(onSubmit: () => void) {
  return render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <InlineConfirm
        message="Cancel your spot on Reef Dive? This can’t be undone. You’re still inside the free-cancellation window, so what you paid comes back to you."
        triggerLabel="Cancel my seat"
        confirmLabel="Yes, cancel my spot"
        cancelLabel="Never mind"
        pendingLabel="Cancelling…"
        triggerClassName="trigger"
        confirmClassName="confirm"
      />
    </form>,
  );
}

describe("InlineConfirm", () => {
  it("starts unarmed: only the trigger renders, and it never submits the form", async () => {
    const onSubmit = vi.fn();
    renderInForm(onSubmit);

    expect(screen.getByRole("button", { name: "Cancel my seat" })).toBeInTheDocument();
    expect(screen.queryByText(/free-cancellation window/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Yes, cancel my spot" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel my seat" }));
    // Arming is a local state flip, not a submit — the trigger is a
    // type="button", so clicking it alone must never post the form.
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("arming reveals the message and a real confirm submit — nothing is sent until that second click", async () => {
    const onSubmit = vi.fn();
    renderInForm(onSubmit);

    await userEvent.click(screen.getByRole("button", { name: "Cancel my seat" }));

    expect(screen.getByText(/free-cancellation window/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel my seat" })).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Yes, cancel my spot" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("backing out with 'never mind' resets to unarmed and submits nothing", async () => {
    const onSubmit = vi.fn();
    renderInForm(onSubmit);

    await userEvent.click(screen.getByRole("button", { name: "Cancel my seat" }));
    await userEvent.click(screen.getByRole("button", { name: "Never mind" }));

    expect(screen.getByRole("button", { name: "Cancel my seat" })).toBeInTheDocument();
    expect(screen.queryByText(/free-cancellation window/)).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  /**
   * One size per row: the Cancel stands beside the confirm, so it is drawn at
   * the row's size rather than a fixed `sm`. Trip tags' rows are `md`, and
   * an `md` confirm beside a fixed `sm` Cancel was a 16px word beside a 14px
   * one; its call site used to shrink the confirm to `sm` to match instead.
   */
  it.each([
    ["sm, the default", undefined, ["text-sm"], ["text-base", "min-h-12"]],
    ["md, when passed size md", "md", ["min-h-12", "text-base"], ["text-sm"]],
  ] as const)(
    "draws the armed Cancel at %s, the size of the confirm beside it",
    async (_, size, has, lacks) => {
      render(
        <form>
          <InlineConfirm
            message="Wreck dives is on 3 departures. Delete it anyway?"
            triggerLabel="Delete"
            confirmLabel="Delete it"
            cancelLabel="Keep it"
            pendingLabel="Deleting…"
            triggerClassName={buttonClass({ variant: "danger-ghost", size: size ?? "sm" })}
            size={size}
          />
        </form>,
      );
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));

      const confirm = screen.getByRole("button", { name: "Delete it" });
      const cancel = screen.getByRole("button", { name: "Keep it" });
      for (const button of [confirm, cancel]) {
        expect(button).toHaveClass(...has);
        for (const token of lacks) expect(button).not.toHaveClass(token);
      }
    },
  );
});

/**
 * **A delete beside the Save it shares a row with** (pixel-craft class 12).
 * Settings' trip tags and boats drew each row's Delete in a form
 * of its own after the edit form, because `InlineConfirm` submits the form it
 * sits in and forms cannot nest — so at 390px a trip tag became a 180px
 * block: the name field, Save alone on the right, Delete alone on the left. A
 * button's `formaction` overrides its form's action, so the confirm can live
 * in the edit form's own action row and post somewhere else; `formnovalidate`
 * keeps an edit someone has half-typed from blocking the delete.
 */
describe("InlineConfirm with its own formAction", () => {
  function renderInEditForm(
    save: () => void,
    remove: (formData: FormData) => void,
    message?: string,
  ) {
    render(
      <form action={save}>
        <input name="lensId" type="hidden" value="lens-1" />
        {message ? (
          <InlineConfirm
            formAction={remove}
            message={message}
            triggerLabel="Delete"
            confirmLabel="Delete it"
            cancelLabel="Keep it"
            pendingLabel="Deleting…"
            triggerClassName="danger"
          />
        ) : (
          <InlineConfirm
            formAction={remove}
            triggerLabel="Delete"
            confirmLabel="Delete it"
            pendingLabel="Deleting…"
            triggerClassName="danger"
          />
        )}
      </form>,
    );
  }

  it.each([
    ["compact", undefined],
    ["with a message", "Wreck dives is on 3 departures. Delete it anyway?"],
  ])("posts the %s confirm to its own action, never the form's", async (_, message) => {
    const save = vi.fn();
    const remove = vi.fn<(formData: FormData) => void>();
    renderInEditForm(save, remove, message);

    const trigger = screen.getByRole("button", { name: "Delete" });
    // Unarmed it is a plain button: no action of any kind rides on it.
    expect(trigger).toHaveAttribute("type", "button");
    expect(trigger).not.toHaveAttribute("formaction");
    await userEvent.click(trigger);

    const confirm = screen.getByRole("button", { name: "Delete it" });
    expect(confirm).toHaveAttribute("type", "submit");
    expect(confirm).toHaveAttribute("formaction");
    expect(confirm).toHaveAttribute("formnovalidate");
    await userEvent.click(confirm);

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    // The row's shared fields travel with it: the id is the one it reads.
    const [posted] = callArgs(remove);
    expect(posted.get("lensId")).toBe("lens-1");
    expect(save).not.toHaveBeenCalled();
  });
});

/** Renders inside a real <form> — the compact mode's confirm tap is a real submit, guarded by this. */
function renderCompactInForm(onSubmit: () => void) {
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <InlineConfirm
        triggerLabel="Sign out"
        confirmLabel="Sign out? Confirm"
        pendingLabel="Signing out…"
        triggerClassName="idle"
        confirmClassName="confirm"
        autoResetMs={4000}
      />
    </form>,
  );
}

describe("InlineConfirm (compact mode — no message)", () => {
  it("starts unarmed and the first tap only arms it, without submitting", async () => {
    const onSubmit = vi.fn();
    renderCompactInForm(onSubmit);

    const button = screen.getByRole("button", { name: "Sign out" });
    await userEvent.click(button);

    expect(screen.getByRole("button", { name: "Sign out? Confirm" })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("a second tap while armed submits", async () => {
    const onSubmit = vi.fn();
    renderCompactInForm(onSubmit);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await userEvent.click(screen.getByRole("button", { name: "Sign out? Confirm" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Escape disarms back to idle without submitting", async () => {
    const onSubmit = vi.fn();
    renderCompactInForm(onSubmit);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await userEvent.keyboard("{Escape}");

    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("losing focus disarms back to idle", async () => {
    const onSubmit = vi.fn();
    renderCompactInForm(onSubmit);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.blur(screen.getByRole("button", { name: "Sign out? Confirm" }));

    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("auto-resets to idle after inactivity", () => {
    vi.useFakeTimers();
    try {
      const onSubmit = vi.fn();
      renderCompactInForm(onSubmit);

      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      expect(screen.getByRole("button", { name: "Sign out? Confirm" })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4000);
      });

      expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("waits for the page's code before it can be armed, in place or with a question", async () => {
  const ui = (
    <form>
      <InlineConfirm triggerLabel="Remove" confirmLabel="Really remove" pendingLabel="Removing…" />
      <InlineConfirm
        triggerLabel="Delete"
        message="Delete this boat?"
        confirmLabel="Yes, delete"
        cancelLabel="Keep it"
        pendingLabel="Deleting…"
      />
    </form>
  );
  const page = serverMarkup(ui);
  const remove = within(page).getByRole("button", { name: "Remove" });
  const ask = within(page).getByRole("button", { name: "Delete" });
  expect(remove).toBeDisabled();
  expect(ask).toBeDisabled();
  await wake(page, ui);
  await userEvent.click(remove);
  expect(within(page).getByRole("button", { name: "Really remove" })).toHaveFocus();
  await userEvent.click(ask);
  expect(within(page).getByRole("button", { name: "Keep it" })).toBeEnabled();
});
