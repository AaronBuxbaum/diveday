// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import type { ReviewActionResult } from "../actions";
import { ReviewRowActions, ReviewRowProvider } from "./ReviewRowActions";

/**
 * The real action is a server action; what this file is about is which component holds its result,
 * so the action itself is a stub that answers with the review it was posted for.
 */
vi.mock("../actions", () => ({
  reviewRowAction: async (_previous: ReviewActionResult, formData: FormData) => {
    const reviewId = String(formData.get("reviewId") ?? "");
    return formData.get("publish") === "true"
      ? { ok: true as const, reviewId, effect: "published" as const }
      : { ok: true as const, reviewId, effect: "hidden" as const, undoReviewId: reviewId };
  },
}));

afterEach(cleanup);

const A = "aaaaaaaa-1111-4222-8333-444444444444";
const B = "bbbbbbbb-1111-4222-8333-444444444444";

const WORDS = {
  publish: "Publish",
  republish: "Republish",
  hide: "Hide",
  hideConfirm: "Hide this review",
  hideReasonLabel: "Why are you taking it down?",
  markStandout: "Mark as standout",
  removeStandout: "Remove standout",
  holdThanks: "Keep thanks from the crew",
  passThanks: "Pass thanks to the crew",
  hiddenToast: "Review hidden",
  undo: "Undo",
  published: "Review published to your schedule page",
};

function bar(reviewId: string, isPublished: boolean) {
  return (
    <ReviewRowActions
      reviewId={reviewId}
      isPublished={isPublished}
      isHidden={false}
      isStandout={false}
      crewThanks={null}
      canStandout={false}
      reasons={[{ value: "spam", label: "Spam or a test" }]}
      moreLabel="More for Yara’s review"
    />
  );
}

function moderatedBar(isStandout = false) {
  return (
    <ReviewRowProvider>
      <ReviewRowActions
        reviewId={A}
        isPublished
        isHidden={false}
        isStandout={isStandout}
        crewThanks={null}
        canStandout
        reasons={[{ value: "spam", label: "Spam or a test" }]}
        moreLabel="More for Yara’s review"
      />
    </ReviewRowProvider>
  );
}

/** The page's shape: three independent lists a review moves between. */
function page({ waiting, published }: { waiting: string[]; published: string[] }) {
  return (
    <ReviewRowProvider>
      <ul>
        {waiting.map((id) => (
          <li key={id}>{bar(id, false)}</li>
        ))}
      </ul>
      <ul>
        {published.map((id) => (
          <li key={id}>{bar(id, true)}</li>
        ))}
      </ul>
    </ReviewRowProvider>
  );
}

/**
 * **The outcome has to survive the move it is reporting.**
 *
 * This page renders waiting, published and hidden as three separate `<ul>`s,
 * and every control in a row's bar exists to move that row from one of them to
 * another. React does not reparent across lists — it unmounts the `<li>` from
 * the list it left and mounts a new one in the list it joined — so a
 * `useActionState` living inside the row was destroyed by the very act it
 * existed to report. Publishing said nothing; a hide lost its Undo.
 *
 * The state lives above the lists now, which is why the second half of each
 * case matters: with one state serving every row, a row that does not check
 * `result.reviewId` would report its neighbour's outcome as its own.
 */
describe("the review row's outcome", () => {
  it("is still on screen after publishing moves the row to another list", async () => {
    const { rerender } = renderStaff(page({ waiting: [A], published: [] }));
    await userEvent.click(screen.getByRole("button", { name: WORDS.publish }));
    expect(await screen.findByText(WORDS.published)).toBeInTheDocument();

    // What the revalidation paints: the same review, now in the published list.
    rerender(page({ waiting: [], published: [A] }));
    expect(screen.getByText(WORDS.published)).toBeInTheDocument();
  });

  it("belongs to the row that was tapped, never to its neighbors", async () => {
    renderStaff(page({ waiting: [A, B], published: [] }));
    const buttons = screen.getAllByRole("button", { name: WORDS.publish });
    expect(buttons).toHaveLength(2);
    if (!buttons[1]) throw new Error("the second waiting row rendered no Publish");
    await userEvent.click(buttons[1]);

    expect(await screen.findAllByText(WORDS.published)).toHaveLength(1);
  });
});

describe("the review row's responsive actions", () => {
  it("keeps Hide and both standout labels on full-height menu rows", async () => {
    const { container } = renderStaff(moderatedBar());
    const actionLine = container.querySelector("div.w-full");
    if (!actionLine) throw new Error("the review action line did not render");
    expect(actionLine).toHaveClass("w-full", "sm:w-auto");

    await userEvent.click(screen.getByLabelText("More for Yara’s review"));
    for (const control of [
      screen.getByRole("button", { name: WORDS.hide }),
      screen.getByRole("button", { name: WORDS.markStandout }),
    ]) {
      expect(control).toHaveClass("min-h-11", "w-full", "items-center", "whitespace-nowrap");
    }

    cleanup();
    renderStaff(moderatedBar(true));
    await userEvent.click(screen.getByLabelText("More for Yara’s review"));
    expect(screen.getByRole("button", { name: WORDS.removeStandout })).toHaveClass(
      "min-h-11",
      "items-center",
      "whitespace-nowrap",
    );
  });

  /**
   * **Nothing rare stands on the row.** Hide and the standout toggle used to sit on every one of
   * twenty published rows; they live behind one disclosure per row now, and only Publish — the act
   * a waiting row is on the page for — keeps its own place outside it.
   */
  it("keeps Hide and the standout toggle behind one per-row ⋯", async () => {
    const { container } = renderStaff(moderatedBar());
    const more = screen.getByLabelText("More for Yara’s review");
    expect(more).toHaveAttribute("aria-expanded", "false");
    // Closed, neither rare act is on the row.
    expect(screen.queryByRole("button", { name: WORDS.markStandout })).toBeNull();
    expect(screen.queryByRole("button", { name: WORDS.hide })).toBeNull();

    await userEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const panel = container.querySelector("[data-row-menu]");
    expect(panel).toContainElement(screen.getByRole("button", { name: WORDS.markStandout }));
    expect(panel).toContainElement(screen.getByRole("button", { name: WORDS.hide }));
  });

  /** **The ⋯ behaves like every menu in the app**. */
  it("closes on a second tap, on Escape and on a tap elsewhere", async () => {
    renderStaff(
      <>
        <p>elsewhere</p>
        {moderatedBar()}
      </>,
    );
    const more = screen.getByLabelText("More for Yara’s review");
    const isOpen = () => more.getAttribute("aria-expanded") === "true";

    await userEvent.click(more);
    expect(isOpen()).toBe(true);
    await userEvent.click(more);
    expect(isOpen()).toBe(false);

    await userEvent.click(more);
    await userEvent.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(more).toHaveFocus();

    await userEvent.click(more);
    await userEvent.click(screen.getByText("elsewhere"));
    expect(isOpen()).toBe(false);
  });

  it("swaps the list for the reason picker in the same panel, and reopens on the list", async () => {
    const { container } = renderStaff(moderatedBar());
    const more = screen.getByLabelText("More for Yara’s review");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("button", { name: WORDS.hide }));
    const panel = container.querySelector("[data-row-menu]");
    expect(panel).toContainElement(screen.getByLabelText(WORDS.hideReasonLabel));
    expect(screen.queryByRole("button", { name: WORDS.markStandout })).toBeNull();

    await userEvent.keyboard("{Escape}");
    await userEvent.click(more);
    expect(screen.getByRole("button", { name: WORDS.markStandout })).toBeInTheDocument();
  });

  /** A review the shop already took down offers neither, so it draws no ⋯. */
  it("draws no ⋯ on a hidden row", () => {
    const { container } = renderStaff(
      <ReviewRowProvider>
        <ReviewRowActions
          reviewId={A}
          isPublished={false}
          isHidden
          isStandout={false}
          crewThanks={null}
          canStandout={false}
          reasons={[{ value: "spam", label: "Spam or a test" }]}
          moreLabel="More for Yara’s review"
        />
      </ReviewRowProvider>,
    );
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    expect(screen.getByRole("button", { name: WORDS.republish })).toBeInTheDocument();
  });
});

/**
 * A hide takes its own row off the group, and off the *page* entirely once a shop has more
 * moderated reviews than fit one — so the toast that offers Undo cannot live in the row.
 */
describe("the hide's undo toast", () => {
  it("renders above the lists, where the hidden row no longer is", async () => {
    const { rerender } = renderStaff(page({ waiting: [], published: [A] }));
    // The rare acts wait behind the row's own disclosure, and the reason picker behind its own
    // inside that; the act is the button inside them (ADR 20260813-review-moderation-has-a-floor).
    await userEvent.click(screen.getByLabelText("More for Yara’s review"));
    await userEvent.click(screen.getByRole("button", { name: WORDS.hide }));
    await userEvent.selectOptions(screen.getByLabelText(WORDS.hideReasonLabel), "spam");
    await userEvent.click(screen.getByRole("button", { name: WORDS.hideConfirm }));

    // The revalidated page: this shop's moderated list is longer than one page,
    // so the review it just hid is not on the page at all any more.
    rerender(page({ waiting: [], published: [] }));
    expect(screen.getByText(WORDS.hiddenToast)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: WORDS.undo })).toBeInTheDocument();
  });
});

describe("the thanks to the crew (loop 5, row 6)", () => {
  function view(ruling: "passed" | "held" | null) {
    return (
      <ReviewRowProvider>
        <ReviewRowActions
          reviewId={A}
          isPublished
          isHidden={false}
          isStandout={false}
          crewThanks={{ ruling }}
          canStandout={false}
          reasons={[]}
          moreLabel="More"
        />
      </ReviewRowProvider>
    );
  }

  it("puts Pass thanks on the row while the thanks waits, and Keep thanks in the menu", async () => {
    renderStaff(view(null));
    expect(screen.getByRole("button", { name: WORDS.passThanks })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: WORDS.holdThanks })).toBeTruthy();
  });

  it("offers Keep thanks in the menu once passed on", async () => {
    renderStaff(view("passed"));
    expect(screen.queryByRole("button", { name: WORDS.passThanks })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: WORDS.holdThanks })).toBeTruthy();
  });

  it("offers Pass thanks in the menu once kept back", async () => {
    renderStaff(view("held"));
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: WORDS.passThanks })).toBeTruthy();
  });
});
