// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { translatorForThisDevice } from "@/features/boarding/offline-manifest/device-translator";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { ROLL_CALL_NOTE_MAX } from "@/lib/boarding/manifests";
import { OFFLINE_MANIFEST_SIGN_IN_PATH } from "@/lib/boarding/offline-manifest-identity";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";
import {
  DiscardedRecordsNotice,
  deviceLocale,
  OFFLINE_BOAT_TARGET_CLASS,
  OfflineStatusLabel,
  RollCallNote,
  relativeAge,
  SignInToSendNotice,
} from "./shared";

const staff = staffTranslator("en-US");

const t = offlineManifestTranslator("en-US");

function onDevice(language: string | undefined) {
  vi.stubGlobal("navigator", language === undefined ? undefined : { language });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the device's own language", () => {
  it("is what the phone says it speaks", () => {
    onDevice("es-MX");
    expect(deviceLocale()).toBe("es-MX");
  });

  it("is nothing where there is no navigator, and the copy falls back to the default", () => {
    onDevice(undefined);
    expect(deviceLocale()).toBeUndefined();
    expect(translatorForThisDevice().locale).toBe("en-US");
  });

  it("reads a regional Spanish phone in Spanish", () => {
    onDevice("es-MX");
    const { t: spoken, locale } = translatorForThisDevice();
    expect(locale).toBe("es-ES");
    expect(spoken("shared.offlineManifest.discarded.heading")).toBe(
      offlineManifestTranslator("es-ES")("shared.offlineManifest.discarded.heading"),
    );
    expect(spoken("shared.offlineManifest.discarded.heading")).not.toBe(
      t("shared.offlineManifest.discarded.heading"),
    );
  });

  it("falls back to the default for a language the app does not carry", () => {
    onDevice("fr-FR");
    expect(translatorForThisDevice().locale).toBe("en-US");
  });
});

describe("relativeAge", () => {
  it("counts back from now, in the device's language", () => {
    onDevice("en-US");
    expect(relativeAge(new Date(nowMs() - 16 * MINUTE_MS))).toBe("16 minutes ago");
  });
});

describe("OFFLINE_BOAT_TARGET_CLASS", () => {
  it("shows a waiting cursor, not a refusal, while a mark is being written", () => {
    expect(OFFLINE_BOAT_TARGET_CLASS.split(" ")).toContain("disabled:cursor-wait");
    expect(OFFLINE_BOAT_TARGET_CLASS.split(" ")).not.toContain("disabled:cursor-not-allowed");
  });
});

describe("OfflineStatusLabel", () => {
  it("sets its words beside the mark", () => {
    render(<OfflineStatusLabel variant="success">Aboard</OfflineStatusLabel>);
    expect(screen.getByText("Aboard")).toBeInTheDocument();
  });
});

describe("RollCallNote", () => {
  it("is a labelled two-line box held to the note limit that hands back what is typed", () => {
    const onChange = vi.fn();
    render(<RollCallNote subjectId="b-1" label="What happened?" value="" onChange={onChange} />);
    const box = screen.getByRole("textbox", { name: "What happened?" });
    expect(box).toHaveAttribute("id", "offline-roll-call-note-b-1");
    expect(box).toHaveAttribute("rows", "2");
    expect(box).toHaveAttribute("maxLength", String(ROLL_CALL_NOTE_MAX));
    expect(box.className).toContain("min-h-[calc(2lh+1.125rem)]");
    fireEvent.change(box, { target: { value: "Picked up north of the reef" } });
    expect(onChange).toHaveBeenCalledWith("Picked up north of the reef");
  });
});

describe("SignInToSendNotice", () => {
  it("says nothing when no roll call is waiting", () => {
    const { container } = render(<SignInToSendNotice t={t} pending={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("counts the waiting marks and links to sign-in", () => {
    render(<SignInToSendNotice t={t} pending={1} />);
    expect(screen.getByText("Sign in to send 1 roll-call mark.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      OFFLINE_MANIFEST_SIGN_IN_PATH,
    );
  });

  it("names a plural count", () => {
    render(<SignInToSendNotice t={t} pending={3} />);
    expect(screen.getByText("Sign in to send 3 roll-call marks.")).toBeInTheDocument();
  });
});

describe("DiscardedRecordsNotice", () => {
  const record = (tripId: string, pendingEvents: number) => ({
    noticeId: `n-${tripId}`,
    tripId,
    tripTitle: `Trip ${tripId}`,
    shopName: "Reef Co",
    shopSlug: "reef-co",
    pendingEvents,
    discardedAt: "2026-08-01T12:00:00.000Z",
  });

  it("says nothing when nothing was thrown away", () => {
    const { container } = render(
      <DiscardedRecordsNotice t={t} records={[]} onAcknowledge={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("names every lost trip with its own count, and is dismissed by hand", () => {
    const onAcknowledge = vi.fn();
    render(
      <DiscardedRecordsNotice
        t={t}
        records={[record("a", 2), record("b", 3)]}
        onAcknowledge={onAcknowledge}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(staff("shared.offlineManifest.discarded.heading"));
    expect(alert).toHaveTextContent(t("shared.offlineManifest.discarded.body"));
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "Reef Co · Trip a · 2 offline changes lost",
      "Reef Co · Trip b · 3 offline changes lost",
    ]);
    expect(onAcknowledge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });
});
