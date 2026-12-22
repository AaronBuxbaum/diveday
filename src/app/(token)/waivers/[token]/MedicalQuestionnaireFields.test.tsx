// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { MedicalQuestionnaire } from "@/lib/waivers/medical";
import { RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { MedicalQuestionnaireFields } from "./MedicalQuestionnaireFields";

/**
 * The medical questionnaire's **branching**, which decides whether a diver is
 * recorded as needing a physician's sign-off.
 *
 * This is a safety-critical surface with real conditional state, and e2e can
 * only ever walk it one way. The property that needs a test of its own is the
 * one a human would never think to click: a Box opened by a primary "yes",
 * answered "yes" inside, and then closed again by changing the primary to "no".
 * Those child answers are now unreachable on screen. If they survive in state,
 * a diver who corrected their answer is still carrying a hidden yes.
 *
 * The words are English by design here (`src/lib/waivers/medical.ts` is
 * `i18n-exempt-file`: published UHMS/DMSC wording, pending H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit), so these
 * tests read the real questionnaire rather than inventing prompts — a question
 * renumbered upstream shows up here.
 */

afterEach(() => {
  cleanup();
});

const COPY = {
  yesLabel: "Yes",
  noLabel: "No",
  referralReassurance: "A yes is not a no — it just means we check with a doctor first.",
  followUpReassurance: "A yes here only opens a few follow-up questions.",
  outcomeClear: "No medical evaluation is required.",
  outcomeReferral: "A doctor should confirm you are fit to dive.",
  outcomeFollowUpsOpen: "A few follow-up questions are still open.",
};

/** The props every render in this file shares. */
const LABELS = { copy: COPY };

/**
 * A minimal questionnaire with the one shape that matters: a primary question
 * that opens a box, two children inside it, and an unrelated primary. Built by
 * hand rather than sliced from the real form so the
 * branching assertions do not move every time the published form is renumbered
 * — the real form is exercised separately below.
 */
const BRANCHING: MedicalQuestionnaire = {
  id: "test-branching",
  version: 1,
  jurisdiction: "rstc",
  title: "Test questionnaire",
  published: RSTC_QUESTIONNAIRE.published,
  intro: "Answer every question.",
  boxes: [{ section: "box_a", title: "BOX A - I HAVE/HAVE HAD:" }],
  questions: [
    {
      id: "p1",
      prompt: "Have you ever had problems with your heart?",
      section: "primary",
      boxSection: "box_a",
      referral: false,
    },
    {
      id: "box_a_1",
      prompt: "Heart surgery",
      section: "box_a",
      parentId: "p1",
      referral: true,
    },
    {
      id: "box_a_2",
      prompt: "High blood pressure",
      section: "box_a",
      parentId: "p1",
      referral: true,
    },
    {
      id: "p2",
      prompt: "Are you pregnant?",
      section: "primary",
      referral: true,
    },
  ],
};

/** The Yes/No radios belonging to one question, found by its prompt text. */
function radiosFor(prompt: string) {
  const fieldset = screen.getByRole("group", { name: prompt });
  return {
    yes: within(fieldset).getByRole("radio", { name: COPY.yesLabel }),
    no: within(fieldset).getByRole("radio", { name: COPY.noLabel }),
  };
}

it("answers the English question, with its courtesy copy as the description", async () => {
  render(
    <MedicalQuestionnaireFields
      questionnaire={BRANCHING}
      courtesy={{ p1: "¿Problemas de corazón?", box_a: "CUADRO A", box_a_1: "Cirugía cardíaca" }}
      {...LABELS}
    />,
  );
  const heart = "Have you ever had problems with your heart?";
  expect(screen.getByRole("group", { name: heart })).toHaveAccessibleDescription(
    "¿Problemas de corazón?",
  );
  await userEvent.setup().click(radiosFor(heart).yes);
  expect(screen.getByText("CUADRO A")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Heart surgery" })).toHaveAccessibleDescription(
    "Cirugía cardíaca",
  );
  expect(screen.getByRole("group", { name: "High blood pressure" })).not.toHaveAttribute(
    "aria-describedby",
  );
});

describe("branch reveal", () => {
  it("keeps a box hidden until its primary question is answered yes", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    expect(screen.queryByText("BOX A - I HAVE/HAVE HAD:")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Heart surgery" })).not.toBeInTheDocument();

    await user.click(radiosFor("Have you ever had problems with your heart?").yes);

    expect(screen.getByText("BOX A - I HAVE/HAVE HAD:")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Heart surgery" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "High blood pressure" })).toBeInTheDocument();
  });

  it("closes the box again when the primary is corrected to no", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const heart = radiosFor("Have you ever had problems with your heart?");

    await user.click(heart.yes);
    expect(screen.getByRole("group", { name: "Heart surgery" })).toBeInTheDocument();

    await user.click(heart.no);
    expect(screen.queryByRole("group", { name: "Heart surgery" })).not.toBeInTheDocument();
    expect(screen.queryByText("BOX A - I HAVE/HAVE HAD:")).not.toBeInTheDocument();
  });

  it("does not open a box for a primary question that has none", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    await user.click(radiosFor("Are you pregnant?").yes);
    expect(screen.queryByText("BOX A - I HAVE/HAVE HAD:")).not.toBeInTheDocument();
  });
});

describe("a closed branch carries no hidden yes", () => {
  /**
   * The reason this component clears child answers rather than merely hiding
   * them. A diver ticks yes, ticks yes inside the box, then realises the
   * primary was wrong and corrects it. The box disappears — but if the child
   * yes is still in state, reopening the box shows it, and any submission built
   * from that state reports a referral the diver never stood behind.
   *
   * **A reopened Box asks again** (owner ruling 2026-09-02). This
   * case used to assert the opposite — that each child read "explicitly no" —
   * which is what a `next[child.id] = false` produces. Both are honest about
   * the *record*: `readMedicalAnswers` writes false for every child of a closed
   * branch whichever we do. The difference is the last thing the diver looks at
   * before signing, and four cardiac answers they gave five minutes ago and
   * have not re-read is not it.
   */
  it("blanks a child answer when its parent flips to no, proven by reopening the box", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const heart = radiosFor("Have you ever had problems with your heart?");

    await user.click(heart.yes);
    await user.click(radiosFor("Heart surgery").yes);
    await user.click(radiosFor("High blood pressure").yes);
    expect(radiosFor("Heart surgery").yes).toBeChecked();

    // Correct the primary, then reopen the branch.
    await user.click(heart.no);
    await user.click(heart.yes);

    // Neither radio is checked: the Box opens unanswered, and each child's own
    // `required` attribute is what holds the signature until it is answered.
    for (const prompt of ["Heart surgery", "High blood pressure"]) {
      const child = radiosFor(prompt);
      expect(child.yes, `${prompt} must not still be yes`).not.toBeChecked();
      expect(child.no, `${prompt} must not be answered for the diver`).not.toBeChecked();
      expect(child.yes, `${prompt} must still block the signature`).toBeRequired();
    }
  });

  it("does not answer a reopened box's questions for a diver who flips a parent twice", async () => {
    // The same sequence the issue describes, at the primary that actually
    // opens Box B on the real questionnaire: the diver never touches the
    // children at all, so nothing may appear in them.
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const heart = radiosFor("Have you ever had problems with your heart?");

    await user.click(heart.yes);
    await user.click(heart.no);
    await user.click(heart.yes);

    for (const prompt of ["Heart surgery", "High blood pressure"]) {
      const child = radiosFor(prompt);
      expect(child.yes, `${prompt} yes`).not.toBeChecked();
      expect(child.no, `${prompt} no`).not.toBeChecked();
    }
  });

  it("leaves an unrelated question's answer alone when a branch closes", async () => {
    // The clearing must be surgical: it walks `parentId`, so a sibling primary
    // answered yes has to survive its neighbour being corrected.
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const heart = radiosFor("Have you ever had problems with your heart?");

    await user.click(radiosFor("Are you pregnant?").yes);
    await user.click(heart.yes);
    await user.click(heart.no);

    expect(radiosFor("Are you pregnant?").yes).toBeChecked();
  });
});

describe("prefilled answers", () => {
  it("reopens a box that initialResponses already answered yes", () => {
    // Resuming a half-finished waiver: the branch must be open on first paint,
    // or the diver silently submits a box they already filled in as unanswered.
    render(
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={{ p1: true, box_a_1: true }}
        {...LABELS}
      />,
    );

    expect(screen.getByRole("group", { name: "Heart surgery" })).toBeInTheDocument();
    expect(radiosFor("Heart surgery").yes).toBeChecked();
  });

  it("does not open a seeded Box's questions for a diver who never saw them", async () => {
    // **The draft-restore hole**. A refused signature saves a
    // draft — most often a mistyped signer name — and a draft written by the
    // old form reader carried an explicit `false` for every child of every
    // unanswered Box. Seeded like that, the diver corrects the name, honestly
    // changes the primary to yes, and the Box opens with its questions already
    // answered. `answer()` never runs, because the value going in is `true`,
    // which is why the fix could not live there alone.
    const user = userEvent.setup();
    render(
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={{ p1: false, box_a_1: false, box_a_2: false }}
        {...LABELS}
      />,
    );

    await user.click(radiosFor("Have you ever had problems with your heart?").yes);

    for (const prompt of ["Heart surgery", "High blood pressure"]) {
      const child = radiosFor(prompt);
      expect(child.yes, `${prompt} yes`).not.toBeChecked();
      expect(child.no, `${prompt} no`).not.toBeChecked();
    }
  });

  it("keeps a seeded answer whose branch is genuinely open", async () => {
    // The other side of the same prune: applicable answers survive it, or
    // resuming a half-finished waiver would lose the diver's real work.
    render(
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={{ p1: true, box_a_1: true, box_a_2: false }}
        {...LABELS}
      />,
    );

    expect(radiosFor("Heart surgery").yes).toBeChecked();
    expect(radiosFor("High blood pressure").no).toBeChecked();
  });

  it("does not mutate the caller's initialResponses object", async () => {
    // The prop is `Readonly<Record<string, boolean>>` and the component copies
    // it into state. If it ever held the reference instead, answering would
    // write through to a server-rendered object.
    const user = userEvent.setup();
    const initial = { p1: true, box_a_1: true };
    render(
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={initial}
        {...LABELS}
      />,
    );

    await user.click(radiosFor("Have you ever had problems with your heart?").no);
    expect(initial).toEqual({ p1: true, box_a_1: true });
  });
});

describe("answers made before hydration", () => {
  it("keeps the answer and opens its Box when JavaScript arrives", async () => {
    // This is the progressively enhanced path a real diver can take on slow
    // dock wifi: the server-rendered radio is usable before the client bundle
    // attaches. Hydration must learn that DOM choice rather than redraw the
    // question as unanswered.
    const host = document.createElement("div");
    document.body.append(host);
    host.innerHTML = renderToString(
      <MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />,
    );
    const heart = within(host).getByRole("group", {
      name: "Have you ever had problems with your heart?",
    });
    const yes = within(heart).getByRole("radio", { name: COPY.yesLabel });
    yes.click();
    expect(yes).toBeChecked();

    const root = hydrateRoot(
      host,
      <MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />,
    );
    try {
      await expect
        .poll(() => within(host).queryByRole("group", { name: "Heart surgery" }))
        .not.toBeNull();
    } finally {
      root.unmount();
      host.remove();
    }
  });

  it("drops a Box's children when the pre-hydration tap closed it", async () => {
    // The mirror of the case above, and the third door into the response map
    //. The effect harvests every checked radio out of the DOM
    // without going through `answer()`. A Box server-rendered open with a
    // checked child, closed by a tap before the bundle attaches, leaves those
    // children checked in the DOM — nothing hid them — so the harvest would
    // pull them into state behind the rule.
    const host = document.createElement("div");
    document.body.append(host);
    const seeded = { p1: true, box_a_1: true };
    host.innerHTML = renderToString(
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={seeded}
        {...LABELS}
      />,
    );
    const heart = within(host).getByRole("group", {
      name: "Have you ever had problems with your heart?",
    });
    within(heart).getByRole("radio", { name: COPY.noLabel }).click();

    const root = hydrateRoot(
      host,
      <MedicalQuestionnaireFields
        questionnaire={BRANCHING}
        initialResponses={seeded}
        {...LABELS}
      />,
    );
    try {
      // The Box closes, which is the parent answer taking effect...
      await expect
        .poll(() => within(host).queryByRole("group", { name: "Heart surgery" }))
        .toBeNull();
      // ...and reopening it must ask again rather than show the harvested yes.
      within(heart).getByRole("radio", { name: COPY.yesLabel }).click();
      await expect
        .poll(() => within(host).queryByRole("group", { name: "Heart surgery" }))
        .not.toBeNull();
      const reopened = within(host).getByRole("group", { name: "Heart surgery" });
      expect(within(reopened).getByRole("radio", { name: COPY.yesLabel })).not.toBeChecked();
    } finally {
      root.unmount();
      host.remove();
    }
  });
});

describe("reassurance copy", () => {
  it("appears only under the questions actually answered yes", async () => {
    // A "yes" on a medical form is the moment a diver worries they have just
    // disqualified themselves. The line is shown per-question and only on yes.
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    expect(screen.queryByText(COPY.referralReassurance)).not.toBeInTheDocument();

    await user.click(radiosFor("Are you pregnant?").yes);
    expect(screen.getAllByText(COPY.referralReassurance)).toHaveLength(1);

    await user.click(radiosFor("Are you pregnant?").no);
    expect(screen.queryByText(COPY.referralReassurance)).not.toBeInTheDocument();
  });

  /**
   * The 2026-08-06 review's finding: "a yes means a doctor should confirm
   * you're fit to dive" was shown under *every* yes, including the seven
   * primaries where the published form's own directions say a yes only opens a
   * Box. Stating a consequence that has not happened — and on those questions
   * may never — is the opposite of reassurance.
   */
  it("promises a doctor only where a yes really is a referral", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    // `p1` opens Box A and is not itself a referral.
    await user.click(radiosFor("Have you ever had problems with your heart?").yes);
    expect(screen.getByText(COPY.followUpReassurance)).toBeInTheDocument();
    expect(screen.queryByText(COPY.referralReassurance)).not.toBeInTheDocument();

    // A yes *inside* the box is a referral, and says so.
    await user.click(radiosFor("Heart surgery").yes);
    expect(screen.getByText(COPY.referralReassurance)).toBeInTheDocument();
  });
});

describe("the live outcome", () => {
  /**
   * Replaces the published form's directions paragraph, which asked the diver
   * to memorise which question numbers carry an asterisk and then apply the
   * rule to their own answers.
   */
  it("says nothing until there is something true to say", () => {
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    for (const text of [COPY.outcomeClear, COPY.outcomeReferral, COPY.outcomeFollowUpsOpen]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
  });

  it("reports the all-clear once every applicable question is a no", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    await user.click(radiosFor("Have you ever had problems with your heart?").no);
    expect(screen.queryByText(COPY.outcomeClear)).not.toBeInTheDocument();

    await user.click(radiosFor("Are you pregnant?").no);
    expect(screen.getByText(COPY.outcomeClear)).toBeInTheDocument();
  });

  it("names the referral as soon as one happens, without waiting for a full form", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    await user.click(radiosFor("Are you pregnant?").yes);
    expect(screen.getByText(COPY.outcomeReferral)).toBeInTheDocument();
    expect(screen.queryByText(COPY.outcomeClear)).not.toBeInTheDocument();
  });

  it("points at an open Box once the page-one questions are all answered", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);

    await user.click(radiosFor("Have you ever had problems with your heart?").yes);
    await user.click(radiosFor("Are you pregnant?").no);

    expect(screen.getByText(COPY.outcomeFollowUpsOpen)).toBeInTheDocument();
  });

  it("goes back to the all-clear when a corrected answer closes the branch", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const heart = radiosFor("Have you ever had problems with your heart?");

    await user.click(heart.yes);
    await user.click(radiosFor("Heart surgery").yes);
    expect(screen.getByText(COPY.outcomeReferral)).toBeInTheDocument();

    await user.click(heart.no);
    await user.click(radiosFor("Are you pregnant?").no);
    expect(screen.getByText(COPY.outcomeClear)).toBeInTheDocument();
    expect(screen.queryByText(COPY.outcomeReferral)).not.toBeInTheDocument();
  });
});

describe("progress scope", () => {
  /**
   * `QuestionnaireProgress` counts `data-question-scope="primary"` radios only.
   * The bar used to open at "0 of 11" — ten numbered questions plus a dental
   * check the form does not ask separately — against a form that asks ten, and
   * then *grew* as a diver's own yes answers opened Boxes.
   */
  it("marks page-one questions apart from the follow-ups a yes opens", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={RSTC_QUESTIONNAIRE} {...LABELS} />);

    const primaryNames = new Set(
      Array.from(
        document.querySelectorAll<HTMLInputElement>('input[data-question-scope="primary"]'),
        (input) => input.name,
      ),
    );
    expect(primaryNames.size).toBe(
      RSTC_QUESTIONNAIRE.questions.filter((q) => q.section === "primary").length,
    );
    // The dental check is Box C's fifth item, so like every Box question it is
    // required once its parent opens and is never one of the ten the bar counts.
    expect(primaryNames.has("q_box_c_5")).toBe(false);

    // Opening a Box adds follow-up radios and leaves the primary count alone.
    await user.click(radiosFor(RSTC_QUESTIONNAIRE.questions[0].prompt).yes);
    const afterOpening = new Set(
      Array.from(
        document.querySelectorAll<HTMLInputElement>('input[data-question-scope="primary"]'),
        (input) => input.name,
      ),
    );
    expect(afterOpening.size).toBe(primaryNames.size);
    expect(
      document.querySelectorAll('input[data-question-scope="follow-up"]').length,
    ).toBeGreaterThan(0);
  });
});

describe("form wiring", () => {
  it("names each radio group per question so a browser enforces one answer each", () => {
    // `required` + a shared `name` per question is what makes an unanswered
    // medical question un-submittable. Nothing else in the page enforces it.
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    const pregnant = radiosFor("Are you pregnant?");

    expect(pregnant.yes).toHaveAttribute("name", "q_p2");
    expect(pregnant.no).toHaveAttribute("name", "q_p2");
    expect(pregnant.yes).toBeRequired();
    expect(pregnant.no).toBeRequired();
    expect(pregnant.yes).toHaveAttribute("value", "yes");
    expect(pregnant.no).toHaveAttribute("value", "no");
  });

  it("renders nothing outside the ten and their boxes", () => {
    // v2 hung a dental question off its own `dental` section, asked of everyone.
    // The published form puts it in Box C, so no such section is rendered any
    // more — and a questionnaire that somehow carried one must not sneak it in.
    render(<MedicalQuestionnaireFields questionnaire={BRANCHING} {...LABELS} />);
    expect(screen.getAllByRole("group")).toHaveLength(2);
    expect(
      screen.getByRole("group", { name: "Have you ever had problems with your heart?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Are you pregnant?" })).toBeInTheDocument();
  });
});

/**
 * **A list, not a card per statement**. The
 * statements are rows of one panel with a rule between them and the answers
 * directly under the words; no question carries a border or a fill of its
 * own. The wording is untouched (H-20260730-jurisdiction-waiver-text-medical, H-20260724-current-typed-name-explicit): the groups are still named by
 * the published prompts, which the tests above read.
 */
describe("the questionnaire's layout", () => {
  it("draws the statements as rows of one list, with no card around any one of them", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MedicalQuestionnaireFields questionnaire={RSTC_QUESTIONNAIRE} {...LABELS} />,
    );
    const opener = RSTC_QUESTIONNAIRE.questions.find((q) => q.boxSection);
    if (!opener) throw new Error("the published form must have a box-opening question");
    await user.click(radiosFor(opener.prompt).yes);
    const lists = container.querySelectorAll("ul");
    expect(lists[0]).toHaveClass("divide-y", "border-y");
    const primaries = RSTC_QUESTIONNAIRE.questions.filter((q) => q.section === "primary");
    expect(lists[0]?.querySelectorAll(":scope > li")).toHaveLength(primaries.length);
    for (const group of screen.getAllByRole("group")) {
      const classes = [...group.classList];
      expect(classes.filter((name) => /^(border|rounded|bg-|p-|px-|py-)/.test(name))).toEqual([]);
      // Yes and No sit directly under the statement, side by side.
      const answers = group.querySelector("legend")?.nextElementSibling;
      expect(answers).toHaveClass("flex");
      expect(answers?.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    }
  });
});

describe("the real published questionnaire", () => {
  it("never leaves a question's last word alone on its line", () => {
    // A prompt is the `<legend>` that names its group, and the app's pretty
    // wrap is set for running text — paragraphs, list items — not for a
    // legend: "…within the past 12 / months." ended on one word at 1280
    // (waiver-active, K-534). Line breaks only; the wording is the published
    // form's and does not change.
    render(<MedicalQuestionnaireFields questionnaire={RSTC_QUESTIONNAIRE} {...LABELS} />);
    const groups = screen.getAllByRole("group");
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.querySelector("legend")).toHaveClass("text-pretty");
    }
  });

  it("renders every primary question and no box until one is answered", () => {
    // Guards against the component quietly dropping a section as the form is
    // revised: primaries are always visible, boxes never are.
    render(<MedicalQuestionnaireFields questionnaire={RSTC_QUESTIONNAIRE} {...LABELS} />);

    const primaries = RSTC_QUESTIONNAIRE.questions.filter((q) => q.section === "primary");
    const boxChildren = RSTC_QUESTIONNAIRE.questions.filter((q) => q.parentId);
    expect(primaries.length).toBeGreaterThan(0);
    expect(boxChildren.length).toBeGreaterThan(0);

    expect(screen.getAllByRole("group")).toHaveLength(primaries.length);
    for (const question of boxChildren) {
      expect(
        screen.queryByRole("group", { name: question.prompt }),
        `${question.id} must stay hidden until its parent is yes`,
      ).not.toBeInTheDocument();
    }
  });

  it("opens exactly the box belonging to the primary that was answered yes", async () => {
    const user = userEvent.setup();
    render(<MedicalQuestionnaireFields questionnaire={RSTC_QUESTIONNAIRE} {...LABELS} />);

    const opener = RSTC_QUESTIONNAIRE.questions.find((q) => q.boxSection);
    if (!opener?.boxSection) throw new Error("the published form must have a box-opening question");
    const ownChildren = RSTC_QUESTIONNAIRE.questions.filter((q) => q.parentId === opener.id);
    const otherChildren = RSTC_QUESTIONNAIRE.questions.filter(
      (q) => q.parentId && q.parentId !== opener.id,
    );

    await user.click(radiosFor(opener.prompt).yes);

    for (const child of ownChildren) {
      expect(
        screen.getByRole("group", { name: child.prompt }),
        `${child.id} belongs to the opened box`,
      ).toBeInTheDocument();
    }
    for (const child of otherChildren) {
      expect(
        screen.queryByRole("group", { name: child.prompt }),
        `${child.id} belongs to a different box and must stay closed`,
      ).not.toBeInTheDocument();
    }
  });
});
