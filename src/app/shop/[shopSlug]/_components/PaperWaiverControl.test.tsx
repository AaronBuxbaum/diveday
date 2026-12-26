// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { PaperWaiverFormState, PaperWaiverRefusal } from "@/lib/waivers/paper-waiver-form";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { PaperWaiverControl } from "./PaperWaiverControl";

/**
 * **What the staffer is still holding after a refusal**.
 *
 * Recording a paper release for a minor is three typed things: the medical
 * attestation, the co-signer's name, the relationship. Every refusal used to
 * `redirect()` back with a `?notice=`, which remounted these uncontrolled
 * inputs with no defaults — so correcting the one thing the notice named began
 * by retyping the other two, at a wet counter with a family waiting.
 *
 * The action's half of that is pinned in
 * `src/app/shop/[shopSlug]/divers/[personId]/paper-waiver.action.test.ts`: a
 * refusal answers with the values rather than a URL. **This file pins the half
 * only a DOM can answer**, and it is not a formality — React resets an
 * uncontrolled form once its action completes, so the values coming back in
 * `useActionState` is necessary and not sufficient. What has to be true is that
 * they are on screen.
 */

const t = staffTranslator("en-US");
const WORDS = {
  open: t("shared.paperWaiver.markSignedOnPaper"),
  attest: t("shared.paperWaiver.medicalAttestationLabel"),
  attestMinor: t("shared.paperWaiver.medicalAttestationMinorLabel"),
  record: t("shared.paperWaiver.recordPaperSignature"),
  neverMind: t("words.dismiss.neverMind"),
  guardianName: t("shared.paperWaiver.guardianNameLabel"),
  relationship: t("shared.paperWaiver.guardianRelationshipLabel"),
  namesake: t("shared.paperWaiver.guardianNamesakeLabel"),
  refusedMedical: t("trips.notices.waiverMedicalAttestation"),
  refusedNameOnRecord: t("divers.notices.waiverGuardianName"),
  refusedError: t("trips.notices.waiverError"),
};

/**
 * A door that refuses once and then accepts, echoing back whatever was
 * submitted — the same contract the three real actions hold to
 * (`paperWaiverRefused`).
 */
function refusingOnce(refusal: PaperWaiverRefusal) {
  const submitted: FormData[] = [];
  let refusalsLeft = 1;
  const action = async (
    _state: PaperWaiverFormState,
    formData: FormData,
  ): Promise<PaperWaiverFormState> => {
    submitted.push(formData);
    if (refusalsLeft-- <= 0) return { status: "idle" };
    return {
      status: "refused",
      refusal,
      typed: {
        medicalAttested: formData.get("medicalAttested") === "on",
        guardianName: String(formData.get("guardianName") ?? ""),
        guardianRelationship: String(formData.get("guardianRelationship") ?? ""),
      },
    };
  };
  return { action, submitted };
}

/** Opens the form for a minor and fills in all three fields. */
async function fillInAMinorsRelease(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: WORDS.open }));
  await user.click(screen.getByLabelText(WORDS.attestMinor));
  await user.type(screen.getByLabelText(WORDS.guardianName), "Ama Boateng");
  await user.selectOptions(screen.getByLabelText(WORDS.relationship), "parent");
}

/** The one tick on a minor’s form, which is the only shape these tests render. */
function medicalBox() {
  return instance(screen.getByLabelText(WORDS.attestMinor), HTMLInputElement);
}

afterEach(cleanup);

describe("a refused paper release", () => {
  it("comes back with the medical tick, the co-signer and the relationship still in it", async () => {
    const user = userEvent.setup();
    const { action, submitted } = refusingOnce("medical_attestation");
    renderStaff(
      <PaperWaiverControl action={action} bookingId="b-1" surface="roster" requiresGuardian />,
    );

    await fillInAMinorsRelease(user);
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    await waitFor(() => expect(screen.getByText(WORDS.refusedMedical)).toBeInTheDocument());
    // The form is still standing — it never navigated — and so is every value.
    expect(medicalBox()).toBeChecked();
    expect(screen.getByLabelText(WORDS.guardianName)).toHaveValue("Ama Boateng");
    expect(screen.getByLabelText(WORDS.relationship)).toHaveValue("parent");
    // And the seat the recording is filed against survived with them.
    expect(submitted[0]?.get("bookingId")).toBe("b-1");
  });

  it("carries those values into the retry rather than silently dropping them", async () => {
    const user = userEvent.setup();
    const { action, submitted } = refusingOnce("medical_attestation");
    renderStaff(
      <PaperWaiverControl action={action} bookingId="b-1" surface="roster" requiresGuardian />,
    );

    await fillInAMinorsRelease(user);
    await user.click(screen.getByRole("button", { name: WORDS.record }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    // The staffer's only remaining act: the one thing the refusal named.
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(submitted[1]?.get("medicalAttested")).toBe("on");
    expect(submitted[1]?.get("guardianName")).toBe("Ama Boateng");
    expect(submitted[1]?.get("guardianRelationship")).toBe("parent");
  });

  /**
   * The refusal an *honest* submission produces, and the reason
   * this matters most: the namesake confirmation exists only on the second
   * pass, so before this the staffer retyped all three values to reach the one
   * new box.
   */
  it("offers the namesake confirmation with everything they typed still beside it", async () => {
    const user = userEvent.setup();
    const { action } = refusingOnce("guardian_name");
    renderStaff(
      <PaperWaiverControl
        action={action}
        bookingId="b-1"
        surface="roster"
        requiresGuardian
        offersNamesake
      />,
    );

    expect(screen.queryByLabelText(WORDS.namesake)).toBeNull();
    await fillInAMinorsRelease(user);
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    await waitFor(() => expect(screen.getByLabelText(WORDS.namesake)).toBeInTheDocument());
    expect(medicalBox()).toBeChecked();
    expect(screen.getByLabelText(WORDS.guardianName)).toHaveValue("Ama Boateng");
    expect(screen.getByLabelText(WORDS.relationship)).toHaveValue("parent");
  });

  /**
   * The diver's record is the absentee door, so the tick — an assertion that
   * this staffer watched two people sign — is never drawn there, refusal or
   * not. The values still come back; only the way through does not.
   */
  it("withholds the namesake confirmation on a surface that does not offer it", async () => {
    const user = userEvent.setup();
    const { action } = refusingOnce("guardian_name");
    renderStaff(<PaperWaiverControl action={action} surface="diver" requiresGuardian />);

    await fillInAMinorsRelease(user);
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    await waitFor(() => expect(screen.getByText(WORDS.refusedNameOnRecord)).toBeInTheDocument());
    expect(screen.queryByLabelText(WORDS.namesake)).toBeNull();
    expect(screen.getByLabelText(WORDS.guardianName)).toHaveValue("Ama Boateng");
  });

  /**
   * The other way the tick can appear: a page-level `?notice=` that named this
   * booking, before any submit here. The counter's refused-form visual capture
   * is taken that way, and it stays a habit fence rather than an enforcement —
   * what contains the assertion is the writer, which honours it only when the
   * two names genuinely match.
   */
  it("draws the namesake confirmation for a page notice too, but never where the surface says no", async () => {
    const { action } = refusingOnce("guardian_name");
    const { rerender } = renderStaff(
      <PaperWaiverControl
        action={action}
        bookingId="b-1"
        surface="roster"
        requiresGuardian
        offersNamesake
        noticedNamesake
        defaultOpen
      />,
    );

    expect(screen.getByLabelText(WORDS.namesake)).toBeInTheDocument();

    rerender(
      <PaperWaiverControl
        action={action}
        bookingId="b-1"
        surface="roster"
        requiresGuardian
        noticedNamesake
        defaultOpen
      />,
    );

    expect(screen.queryByLabelText(WORDS.namesake)).toBeNull();
  });

  it("forgets what was typed when the staffer backs out", async () => {
    const user = userEvent.setup();
    const { action } = refusingOnce("medical_attestation");
    renderStaff(
      <PaperWaiverControl action={action} bookingId="b-1" surface="roster" requiresGuardian />,
    );

    await fillInAMinorsRelease(user);
    await user.click(screen.getByRole("button", { name: WORDS.record }));
    await waitFor(() => expect(screen.getByText(WORDS.refusedMedical)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: WORDS.neverMind }));
    await user.click(screen.getByRole("button", { name: WORDS.open }));

    // "Never mind" means it: a form that quietly remembered the last attempt's
    // co-signer would be standing a name up on a legal release nobody retyped.
    expect(medicalBox()).not.toBeChecked();
    expect(screen.getByLabelText(WORDS.guardianName)).toHaveValue("");
    expect(screen.getByLabelText(WORDS.relationship)).toHaveValue("");
    expect(screen.queryByText(WORDS.refusedMedical)).toBeNull();
  });

  it("says nothing extra when the recording lands", async () => {
    const user = userEvent.setup();
    const { action, submitted } = refusingOnce("error");
    // `refusalsLeft` is spent by the first submit, so the second one succeeds.
    renderStaff(<PaperWaiverControl action={action} surface="roster" />);

    await user.click(screen.getByRole("button", { name: WORDS.open }));
    await user.click(screen.getByLabelText(WORDS.attest));
    await user.click(screen.getByRole("button", { name: WORDS.record }));
    await waitFor(() => expect(screen.getByText(WORDS.refusedError)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(screen.queryByText(WORDS.refusedError)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

/**
 * **Who answered the health questions**. #1452 widened the *online* guardian consent on 2026-09-10
 * to
 * name the health questions, for the reason every agency form is built around:
 * a twelve-year-old answers "No" to the lungs question because nobody told
 * them they were treated for asthma at six. The paper path kept the narrower
 * sentence, which says the staffer read the questionnaire and nothing about
 * who filled it in — and on a minor's record that was the only medical
 * assertion there was.
 *
 * One boolean, two sentences, one tick either way. The adult half is asserted
 * too, because the failure that would matter is the minor's clause leaking
 * onto every ordinary release.
 */
describe("the medical attestation on a minor's release", () => {
  it("names the parent or guardian as the one who answered, and stays one tick", async () => {
    const user = userEvent.setup();
    const { action, submitted } = refusingOnce("error");
    renderStaff(<PaperWaiverControl action={action} surface="roster" requiresGuardian />);

    await user.click(screen.getByRole("button", { name: WORDS.open }));

    expect(screen.getByLabelText(WORDS.attestMinor)).toBeInTheDocument();
    expect(screen.queryByLabelText(WORDS.attest)).toBeNull();
    // Still the one tick the writer refuses without. A second checkbox beside
    // it is the shape this deliberately is not (option 3 on the issue).
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(medicalBox()).toBeRequired();
    expect(medicalBox()).toHaveAttribute("name", "medicalAttested");

    await user.click(medicalBox());
    await user.type(screen.getByLabelText(WORDS.guardianName), "Ama Boateng");
    await user.selectOptions(screen.getByLabelText(WORDS.relationship), "parent");
    await user.click(screen.getByRole("button", { name: WORDS.record }));

    // And it posts exactly what it always posted: the clause is what the
    // staffer asserts, not a new field for `recordInPersonWaiver` to read.
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]?.get("medicalAttested")).toBe("on");
    expect(submitted[0]?.get("medicalAnsweredBy")).toBeNull();
  });

  it("leaves an adult's release saying what it said before", async () => {
    const user = userEvent.setup();
    const { action } = refusingOnce("error");
    renderStaff(<PaperWaiverControl action={action} surface="roster" />);

    await user.click(screen.getByRole("button", { name: WORDS.open }));

    expect(screen.getByLabelText(WORDS.attest)).toBeInTheDocument();
    expect(screen.queryByLabelText(WORDS.attestMinor)).toBeNull();
  });
});
