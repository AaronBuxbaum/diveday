// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agencyLinkLabel } from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-words";
import { staffTranslator } from "@/i18n/staff-messages";
import { callArgs } from "@/test/mock-calls";
import { renderStaff } from "@/test/staff-intl";
import { AgencyCheck } from "./AgencyCheck";
import "@/test/client-navigation";
import { instance } from "@/test/narrow";

vi.mock("@/components/useCertCheckExtension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/useCertCheckExtension")>()),
  requestAgencyPage: vi.fn(),
}));
vi.mock("@/app/actions/agency-check-report", () => ({
  reportAgencyCheckPageAction: vi.fn(async () => {}),
}));
const { requestAgencyPage } = await import("@/components/useCertCheckExtension");
const { reportAgencyCheckPageAction } = await import("@/app/actions/agency-check-report");

/**
 * A PADI card on the diver record at a shop whose PADI checks are off (H-20261014-padi-divechek):
 * the link stays, and with the extension here a muted line says who can turn the checks on.
 */
const t = staffTranslator("en-US");
const OFF =
  "PADI checks are off for this shop. An owner or manager can turn them on in Settings, Features.";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-diveday-cert-check");
  vi.mocked(requestAgencyPage).mockReset();
  vi.mocked(reportAgencyCheckPageAction).mockClear();
});

const LENA = {
  agency: "ssi" as const,
  firstName: "Lena",
  lastName: "Ortiz",
  birthDate: null,
  cardNumber: "123456",
};

type Props = Parameters<typeof AgencyCheck>[0];

/** One card on the record, as `AgencyCheckLink` draws it. */
function renderCard(
  agency: "ssi" | "padi" | "naui",
  card: Partial<Props["card"]>,
  props: Partial<Omit<Props, "card">> = {},
) {
  const agencyLink = agencyLinkLabel(t, agency);
  if (!agencyLink) throw new Error(`no page for ${agency}`);
  renderStaff(
    <AgencyCheck
      card={{ certificationId: "c-1", query: null, fullName: "Lena Ortiz", ...card }}
      awaiting
      action={vi.fn(async () => null)}
      agencyLink={agencyLink}
      locale="en-US"
      timeZone="UTC"
      {...props}
    />,
  );
}

function renderSsiCard(action = vi.fn(async () => null)) {
  renderCard("ssi", { query: LENA }, { action });
  return action;
}

describe("AgencyCheck and the extension's version", () => {
  it("leaves SSI's manual check to the staffer without judging a page", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "manual_opened" });
    const action = renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    expect(screen.getByText(t("divers.certifications.agencyCheck.manualOpened"))).toBeVisible();
    expect(action).not.toHaveBeenCalled();
    expect(reportAgencyCheckPageAction).not.toHaveBeenCalled();
  });
  it("draws the agency's link, not the button, for a copy older than DiveDay needs", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.4.0");
    renderSsiCard();
    expect(screen.getByRole("link", { name: "Check with SSI" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check with SSI" })).toBeNull();
    cleanup();

    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderSsiCard();
    expect(screen.getByRole("button", { name: "Check with SSI" })).toBeVisible();
  });
});

describe("AgencyCheck when the agency's page cannot be read", () => {
  const shape = {
    path: "/online diver check",
    title: "",
    headings: [],
    boxes: [{ tag: "input" as const, type: "text" as const, words: "_" }],
    buttons: ["search"],
    forms: 1,
    frames: 0,
    password: false,
    captcha: true,
  };

  it("says SSI asks for a human, with SSI's link, judges nothing, and logs the page's shape", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({
      ok: false,
      reason: "captcha",
      pageShape: shape,
    });
    const action = renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    expect(
      await screen.findByText("SSI is asking if you’re human. Check on its page."),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Check with SSI" })).toBeVisible();
    // Domain review R7 (operational): the link takes the button's place.
    expect(screen.queryByRole("button", { name: "Check with SSI" })).toBeNull();
    expect(action).not.toHaveBeenCalled();
    const [posted] = callArgs(vi.mocked(reportAgencyCheckPageAction));
    if (!posted) throw new Error("no form was posted");
    expect(Object.fromEntries(posted.entries())).toEqual({
      agency: "ssi",
      reason: "captcha",
      version: "1.10.0",
      pageShape: JSON.stringify(shape),
    });
    // The diver's details never ride along.
    expect(JSON.stringify(Object.fromEntries(posted.entries()))).not.toMatch(/Lena|Ortiz|123456/);
  });

  /**
   * Domain review R7 (operational) 1: the report is fire and forget and may
   * never arrive, so the sentence never says DiveDay was told.
   */
  it("says SSI's page changed, claims no report arrived, and sends nothing for a signed-out PADI page", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(reportAgencyCheckPageAction).mockRejectedValueOnce(new Error("dropped"));
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "page_changed" });
    renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    const sentence = await screen.findByText("SSI’s page has changed. Check on its page.");
    expect(sentence).toBeVisible();
    expect(sentence.textContent).not.toMatch(/told|DiveDay/);
    expect(screen.getByRole("link", { name: "Check with SSI" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check with SSI" })).toBeNull();
    expect(reportAgencyCheckPageAction).toHaveBeenCalledTimes(1);
    cleanup();

    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "signed_out" });
    renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    expect(reportAgencyCheckPageAction).toHaveBeenCalledTimes(1);
  });
});

describe("AgencyCheck when this copy of the extension does not check the agency", () => {
  /** Domain review R7 (operational), nit: its own sentence, and the link in the button's place. */
  it("says to update the extension, with SSI's link", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "unsupported" });
    renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    expect(
      await screen.findByText("This copy of the extension doesn’t check SSI. Update it."),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Check with SSI" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check with SSI" })).toBeNull();
  });

  it("keeps the button for another try, beside the link, after a page it could not read", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "timeout" });
    renderSsiCard();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    expect(await screen.findByText("Couldn’t read SSI’s page.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check with SSI" })).toBeEnabled();
    expect(screen.getAllByRole("link", { name: "Check with SSI" })).toHaveLength(1);
  });
});

function renderPadiCard(offNote: string | undefined) {
  renderCard("padi", {}, { offNote });
}

describe("AgencyCheck with PADI's checks off", () => {
  /** Domain review R4-5. */
  it("keeps the link, and says who can turn the checks on only when the extension is here", () => {
    renderPadiCard(OFF);
    expect(screen.getByRole("link", { name: "Check with PADI (member sign-in)" })).toBeVisible();
    expect(screen.queryByText(OFF)).toBeNull();
    cleanup();

    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderPadiCard(OFF);
    expect(screen.getByRole("link", { name: "Check with PADI (member sign-in)" })).toBeVisible();
    expect(screen.getByText(OFF)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check with PADI" })).toBeNull();
  });

  it("says nothing more for a card whose check is simply not offered", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderPadiCard(undefined);
    expect(screen.queryByText(OFF)).toBeNull();
  });
});

const NAUI_QUERY = {
  agency: "naui" as const,
  firstName: "María",
  lastName: "López",
  birthDate: "1990-04-12",
  cardNumber: null,
};

function renderNauiCard(
  action: Props["action"],
  card: Partial<Props["card"]> = {},
  props: Partial<Omit<Props, "card">> = {},
) {
  renderCard(
    "naui",
    { query: NAUI_QUERY, fullName: "María García López", ...card },
    { action, ...props },
  );
}

describe("AgencyCheck when the browser is in the way", () => {
  /** extension-certs-07: Chrome's site access, said as Chrome's. */
  it("says Chrome keeps the extension off the agency's site, and logs nothing", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "no_access" });
    renderNauiCard(vi.fn(async () => null));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with NAUI" }));
    });
    expect(
      await screen.findByText(
        "Chrome keeps the extension off NAUI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
      ),
    ).toBeVisible();
    expect(reportAgencyCheckPageAction).not.toHaveBeenCalled();
  });

  /** extension-certs-04: a page left open across an update is told to reload. */
  it("says the extension was updated and to reload", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "extension_reloaded" });
    renderNauiCard(vi.fn(async () => null));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with NAUI" }));
    });
    expect(
      await screen.findByText(t("divers.certifications.agencyCheck.extensionReloaded")),
    ).toBeVisible();
  });

  /** extension-certs-08: "Sign in to the PADI Pros' Site first" links to where that happens. */
  it("links a signed-out PADI check to PADI's sign-in", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: false, reason: "signed_out" });
    renderCard("padi", { query: { ...NAUI_QUERY, agency: "padi" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with PADI" }));
    });
    expect(
      await screen.findByRole("link", { name: t("divers.certifications.agencyCheck.signIn") }),
    ).toHaveAttribute("href", "https://pro.padi.com/");
  });
});

describe("AgencyCheck's match", () => {
  it("draws its Undo toast in the card's flow, not over the record", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: true, pageText: "page" });
    const action: Props["action"] = async () => ({
      ok: true,
      verdict: "match",
      effect: "certified",
      undo: { certificationId: "c-1" },
    });
    renderCard("ssi", { query: LENA }, { action });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with SSI" }));
    });
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(undo.closest(".fixed")).toBeNull();
  });
});

describe("AgencyCheck and the diver's name", () => {
  /** extension-certs-10: "María García López" is tried as García López when López finds nobody. */
  it("tries the rest of a three-word name as the family name once, and posts the names it typed", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: true, pageText: "page" });
    const action = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, verdict: "no_record" })
      .mockResolvedValueOnce({ ok: true, verdict: "no_record" });
    renderNauiCard(action);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with NAUI" }));
    });
    expect(vi.mocked(requestAgencyPage).mock.calls.map(([query]) => query.lastName)).toEqual([
      "López",
      "García López",
    ]);
    const second = instance(action.mock.calls[1]?.[1], FormData);
    expect(second.get("lastName")).toBe("García López");
    expect(
      await screen.findByRole("button", {
        name: t("divers.certifications.agencyCheck.anotherSpelling"),
      }),
    ).toBeVisible();
  });

  it("checks again with the names the staffer typed", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestAgencyPage).mockResolvedValue({ ok: true, pageText: "page" });
    const action = vi.fn().mockResolvedValue({ ok: true, verdict: "namesake" });
    renderNauiCard(action, {
      fullName: "Bob Smith",
      query: { ...NAUI_QUERY, firstName: "Bob", lastName: "Smith" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check with NAUI" }));
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: t("divers.certifications.agencyCheck.anotherSpelling"),
      }),
    );
    fireEvent.change(screen.getByLabelText(t("divers.certifications.agencyCheck.givenName")), {
      target: { value: "Robert" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    });
    expect(vi.mocked(requestAgencyPage).mock.calls.at(-1)?.[0]).toMatchObject({
      firstName: "Robert",
      lastName: "Smith",
    });
    const posted = instance(action.mock.calls.at(-1)?.[1], FormData);
    expect(posted.get("firstName")).toBe("Robert");
  });

  /** extension-certs-11: no button, and the reason in its place. */
  it("says what the record lacks instead of drawing no button at all", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderNauiCard(
      vi.fn(async () => null),
      { query: null },
      { missing: { text: "Add a birth date to check with NAUI.", href: "#diver-date-of-birth" } },
    );
    expect(
      screen.getByRole("link", { name: "Add a birth date to check with NAUI." }),
    ).toHaveAttribute("href", "#diver-date-of-birth");
  });

  /** extension-certs-12: a check short of a match is still there after a reload. */
  it("shows the card's last check until it is checked again", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderNauiCard(
      vi.fn(async () => null),
      {
        lastCheck: { verdict: "no_record", at: "2026-12-01T15:30:00.000Z", byName: "Ana" },
      },
    );
    expect(screen.getByText(/^Last checked .* by Ana\./)).toBeVisible();
  });
});
