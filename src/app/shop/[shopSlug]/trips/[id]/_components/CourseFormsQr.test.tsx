// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { router } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { CourseFormsQrButton, CourseFormsQrProvider } from "./CourseFormsQr";
import { COURSE_FORMS_QR, PARTY_WAIVERS_QR, SOLO_WAIVER_QR } from "./qr-signing";

const t = staffTranslator("en-US");
const showFormsFor = (name: string) => t(COURSE_FORMS_QR.showFor, { name });
afterEach(cleanup);

describe("course forms QR", () => {
  it("shows one student's code and discards a stale response after switching", async () => {
    let first!: (result: { ok: true; qr: string }) => void;
    const action = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            first = resolve;
          }),
      )
      .mockResolvedValueOnce({ ok: true, qr: "data:image/png;base64,Qg==" });
    renderStaff(
      <CourseFormsQrProvider action={action} seat={{ tripId: "t" }} signing={COURSE_FORMS_QR}>
        <CourseFormsQrButton bookingId="a" name="Ada" />
        <CourseFormsQrButton bookingId="b" name="Bea" />
      </CourseFormsQrProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: showFormsFor("Ada") }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Ada");
    fireEvent.click(screen.getByRole("button", { name: t(COURSE_FORMS_QR.close) }));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: showFormsFor("Bea") }));
    await act(async () => {});
    await act(async () => {
      first({ ok: true, qr: "data:image/png;base64,QQ==" });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("Bea");
    expect(screen.getByRole("img")).toHaveAttribute("src", "data:image/png;base64,Qg==");
    expect(screen.queryByText(/\/ready\//)).toBeNull();
  });

  it("shows a minor's code only after the desk confirms a guardian is here (issue 3986)", async () => {
    const action = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, guardianCheck: true })
      .mockResolvedValueOnce({ ok: true, qr: "data:image/png;base64,Qg==" });
    renderStaff(
      <CourseFormsQrProvider action={action} seat={{ tripId: "t" }} signing={PARTY_WAIVERS_QR}>
        <CourseFormsQrButton bookingId="m" name="Mia" />
      </CourseFormsQrProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: t(PARTY_WAIVERS_QR.showFor, { name: "Mia" }) }),
    );
    await act(async () => {});
    expect(screen.getByRole("dialog")).toHaveTextContent(t(PARTY_WAIVERS_QR.guardian.check));
    expect(screen.queryByRole("img")).toBeNull();
    expect(action).toHaveBeenLastCalledWith({
      tripId: "t",
      bookingId: "m",
      guardianPresent: undefined,
    });
    fireEvent.click(screen.getByRole("button", { name: t(PARTY_WAIVERS_QR.guardian.confirm) }));
    await act(async () => {});
    expect(action).toHaveBeenLastCalledWith({ tripId: "t", bookingId: "m", guardianPresent: true });
    expect(screen.getByRole("img")).toHaveAttribute("src", "data:image/png;base64,Qg==");
  });

  it("words one guest's own waiver without calling them a party", () => {
    renderStaff(
      <CourseFormsQrProvider
        action={() => new Promise(() => {})}
        seat={{ tripId: "t" }}
        signing={SOLO_WAIVER_QR}
      >
        <CourseFormsQrButton bookingId="s" name="Sol" />
      </CourseFormsQrProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: t(SOLO_WAIVER_QR.showFor, { name: "Sol" }) }),
    );
    expect(screen.getByRole("dialog")).toHaveAccessibleName(t(SOLO_WAIVER_QR.title));
    expect(screen.getByText(t(SOLO_WAIVER_QR.scan))).toBeVisible();
  });
});
