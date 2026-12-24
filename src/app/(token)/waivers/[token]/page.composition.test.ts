// @vitest-environment jsdom

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toEmail } from "@/lib/people/email";
import "@/test/fake-next-server";
import { setRequestFirstHandLocale, setRequestLocale } from "@/test/fake-i18n-request";
import "@/test/fake-analytics";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { createBookingParty } from "@/db/bookings/bookings";
import { createPerson } from "@/db/people/people";
import { bookings, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver as completeWaiverDirectly } from "@/db/waivers/waivers-completion";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { medicalQuestionField, questionnaireForJurisdiction } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { requestWith } from "@/test/harness";
import {
  claimedDevice,
  clearAnswers,
  draftsOf,
  issueCounterLink,
  medicalReferralAnswers,
  now,
  openOnDevice,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";

const ctx = fileScopedShopContext();
const context = waiverContextFor(ctx);

vi.mock("@/features/platform/render-connection", () => ({
  connectionForRoute: vi.fn(async () => undefined),
}));
vi.mock("@/db/waivers/waivers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/waivers/waivers")>();
  return {
    ...actual,
    recordWaiverDraft: vi.fn(actual.recordWaiverDraft),
    completeWaiver: vi.fn(actual.completeWaiver),
  };
});
vi.mock("@/db/waivers/waiver-signing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/waivers/waiver-signing")>();
  return { ...actual, getWaiverSignerOnFile: vi.fn(actual.getWaiverSignerOnFile) };
});
let cookieJar: ReturnType<typeof requestWith>;

import { getWaiverSignerOnFile } from "@/db/waivers/waiver-signing";
import { completeWaiver, recordWaiverDraft } from "@/db/waivers/waivers";
import { default as ThreadWaiverPage } from "../../ready/[token]/waiver/page";
import { completeWaiverAction, saveWaiverDraftAction } from "./actions";
import { default as WaiverPage } from "./page";

beforeEach(() => {
  setRequestFirstHandLocale("es-ES");
  cookieJar = requestWith({});
});
afterEach(() => {
  vi.clearAllMocks();
});

async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
    throw error;
  }
  throw new Error("action returned without redirecting");
}

const renderWaiverPage = async (token: string) =>
  renderToStaticMarkup(
    await WaiverPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) }),
  );

const renderThreadWaiverPage = async (token: string) =>
  renderToStaticMarkup(
    await ThreadWaiverPage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve({}),
    }),
  );

async function openLink() {
  const { db, shop } = ctx;
  const person = await createPerson(db, {
    shopId: shop.id,
    fullName: "Jordan Waiver",
    email: toEmail(`jordan-waiver.${crypto.randomUUID().slice(0, 6)}@example.test`),
    phone: null,
    origin: "waitlist",
  });
  const issued = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id });
  if (!issued.ok) throw new Error(`waiver request refused: ${issued.reason}`);
  if (issued.key.kind !== "release") throw new Error("expected a release link");
  return { db, shop, person, token: issued.key.token, recordId: issued.recordId };
}

async function bookedSeat(fullName: string) {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("seeded shop has no upcoming trip");
  const slug = `${fullName.toLowerCase().replace(/\W+/g, ".")}.${crypto.randomUUID().slice(0, 6)}`;
  const party = await createBookingParty(db, [
    { actor: "public", shopId: shop.id, tripId: trip.id, fullName, email: `${slug}@example.com` },
  ]);
  if (!party.ok || !party.bookings[0]) throw new Error("booking failed");
  const bookingId = party.bookings[0].bookingId;
  const readiness = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId,
    purpose: "readiness",
  });
  if (!readiness) throw new Error("readiness link missing");
  const hold = () =>
    db.update(bookings).set({ identityUnconfirmedAt: now }).where(eq(bookings.id, bookingId));
  return { db, shop, bookingId, readiness: readiness.token, hold };
}

function signedForm(
  shop: { jurisdiction: Parameters<typeof questionnaireForJurisdiction>[0] },
  fields: Record<string, string>,
  skip: (questionId: string) => boolean = () => false,
): FormData {
  const form = new FormData();
  const questionnaire = questionnaireForJurisdiction(shop.jurisdiction);
  for (const question of questionnaire.questions) {
    if (!question.parentId && !skip(question.id)) form.set(medicalQuestionField(question.id), "no");
  }
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

async function personOnFile(personId: string) {
  const [row] = await ctx.db
    .select({
      name: peopleWithRemoved.emergencyContactName,
      phone: peopleWithRemoved.emergencyContactPhone,
      locale: peopleWithRemoved.locale,
    })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, personId));
  if (!row) throw new Error("person missing");
  return row;
}

async function recordStatus(recordId: string) {
  const [row] = await ctx.db
    .select({ status: waiverRecords.status })
    .from(waiverRecords)
    .where(eq(waiverRecords.id, recordId));
  return row?.status;
}

function railStep(html: string, step: string): string {
  const start = html.indexOf(`data-rail-step="${step}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
}

describe("the waiver's pacing", () => {
  it("does not close Medical on a record the shop is still holding", async () => {
    const rails = new Map<string, string>();
    for (const [name, answers] of [
      ["held", medicalReferralAnswers],
      ["clear", clearAnswers],
    ] as const) {
      const fixture = await context();
      const issued = await issueWaiverRequest(fixture.db, {
        shopId: fixture.shop.id,
        personId: fixture.booking.personId,
        now,
      });
      if (!issued.ok || issued.key.kind !== "release") throw new Error("expected a release link");
      const signed = await completeWaiverDirectly(fixture.db, issued.key, {
        signerName: fixture.person.fullName,
        agreed: true,
        medicalAnswers: answers,
        now,
      });
      expect(signed).toMatchObject({ ok: true });
      rails.set(name, railStep(await renderWaiverPage(issued.key.token), "medical"));
      expect(rails.get(name)).toMatch(/^data-rail-step="medical"/);
    }
    expect(rails.get("held")).not.toContain("data-rail-done");
    expect(rails.get("clear")).toContain("data-rail-done");
  });
});

describe("the emergency contact's two boxes", () => {
  it("refuses a half-filled pair rather than sending half of it to a writer", async () => {
    const half = { emergencyContactName: "Robin Shore", emergencyContactPhone: "" };

    const signing = await openLink();
    const signTarget = await redirectedTo(() =>
      completeWaiverAction(
        signing.token,
        signedForm(signing.shop, {
          signerName: signing.person.fullName,
          acknowledged: "on",
          ...half,
        }),
      ),
    );
    expect(signTarget).toMatch(
      new RegExp(`^/waivers/${signing.token}\\?error=invalid&field=emergencyContactPhone&at=\\w+#`),
    );
    expect(vi.mocked(completeWaiver)).not.toHaveBeenCalled();
    expect(await recordStatus(signing.recordId)).toBe("pending");
    expect(await personOnFile(signing.person.id)).toMatchObject({ name: null, phone: null });

    const drafting = await openLink();
    const draftTarget = await redirectedTo(() =>
      saveWaiverDraftAction(
        drafting.token,
        signedForm(drafting.shop, { signerName: "Half Way", ...half }),
      ),
    );
    expect(draftTarget).toMatch(
      new RegExp(
        `^/waivers/${drafting.token}\\?error=invalid&field=emergencyContactPhone&at=\\w+#`,
      ),
    );
    const [draft] = await draftsOf(drafting.db, drafting.recordId);
    expect(draft?.signerName).toBe("Half Way");
    expect(await personOnFile(drafting.person.id)).toMatchObject({ name: null, phone: null });
  });

  it("writes a whole pair on the draft, the signature and the re-save after a refused signature", async () => {
    const pair = { emergencyContactName: "Robin Shore", emergencyContactPhone: "+1 305 555 0101" };
    const written = { name: pair.emergencyContactName, phone: pair.emergencyContactPhone };

    const drafting = await openLink();
    expect(
      await redirectedTo(() =>
        saveWaiverDraftAction(
          drafting.token,
          signedForm(drafting.shop, { signerName: "Half Way", ...pair }),
        ),
      ),
    ).toBe(`/waivers/${drafting.token}?saved=1`);
    expect(await personOnFile(drafting.person.id)).toMatchObject(written);

    const signing = await openLink();
    expect(
      await redirectedTo(() =>
        completeWaiverAction(
          signing.token,
          signedForm(signing.shop, {
            signerName: signing.person.fullName,
            acknowledged: "on",
            ...pair,
          }),
        ),
      ),
    ).toBe(`/waivers/${signing.token}`);
    expect(await personOnFile(signing.person.id)).toMatchObject(written);

    const mismatched = await openLink();
    expect(
      await redirectedTo(() =>
        completeWaiverAction(
          mismatched.token,
          signedForm(mismatched.shop, {
            signerName: "Somebody Else Entirely",
            acknowledged: "on",
            ...pair,
          }),
        ),
      ),
    ).toMatch(
      new RegExp(`^/waivers/${mismatched.token}\\?error=invalid&field=signerNameMismatch&`),
    );
    expect(await recordStatus(mismatched.recordId)).toBe("pending");
    expect(await personOnFile(mismatched.person.id)).toMatchObject(written);
  });
});

describe("what this slice was forbidden to touch", () => {
  it("puts the courtesy copy beside every English paragraph for a Spanish reader", async () => {
    setRequestLocale("es-ES");
    const { token, db, recordId } = await openLink();
    const [record] = await db
      .select({ body: waiverRecords.templateBody })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, recordId));
    const page = new DOMParser().parseFromString(await renderWaiverPage(token), "text/html");
    const release = page.querySelector("[data-waiver-template-body]");
    const english = [...(release?.querySelectorAll('[lang="en"]') ?? [])];
    expect(english.map((paragraph) => paragraph.textContent).join("\n\n")).toBe(record?.body);
    for (const paragraph of english) {
      expect(paragraph.nextElementSibling?.getAttribute("lang")).toBe("es");
    }
    expect(release?.previousElementSibling?.textContent).toBe(
      "Traducción de cortesía; firmas el texto en inglés.",
    );
    const first = page.querySelector("fieldset[aria-describedby]");
    expect(first?.querySelector("legend")?.textContent).toMatch(/^I have had problems/);
    expect(first?.querySelector('[lang="es"]')?.textContent).toMatch(/^He tenido problemas/);
  });

  it("says which part is untranslated when the shop wrote its own release", async () => {
    setRequestLocale("es-ES");
    const { token, db, recordId } = await openLink();
    await db
      .update(waiverRecords)
      .set({ templateBody: "Our own release.\n\nNo refunds." })
      .where(eq(waiverRecords.id, recordId));
    const page = new DOMParser().parseFromString(await renderWaiverPage(token), "text/html");
    const release = page.querySelector("[data-waiver-template-body]");
    expect(release?.textContent).toBe("Our own release.\n\nNo refunds.");
    expect(page.body.textContent).toContain("solo están en inglés");
    expect(page.querySelectorAll('fieldset [lang="es"]').length).toBeGreaterThan(0);
  });

  it("presents the release in full", async () => {
    const { token, db, recordId } = await openLink();
    const [record] = await db
      .select({ body: waiverRecords.templateBody })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, recordId));
    const body = record?.body ?? "";
    expect(body.length).toBeGreaterThan(200);
    const html = await renderWaiverPage(token);
    const opens = html.indexOf("<div data-waiver-template-body");
    expect(opens).toBeGreaterThan(-1);
    const bodyTag = html.slice(opens, html.indexOf(">", opens) + 1);
    const section = html.lastIndexOf("<section", opens);
    expect(section).toBeGreaterThan(-1);
    const around = html.slice(section, html.indexOf("</section>", opens));
    const text = renderToStaticMarkup(body);
    expect(html.slice(opens + bodyTag.length).startsWith(`${text}</div>`)).toBe(true);
    expect(bodyTag).toContain("whitespace-pre-wrap");
    for (const pattern of [
      /<details/,
      /<summary/,
      /line-clamp/,
      /max-h-/,
      /overflow-y-(auto|scroll)/,
    ]) {
      expect(around).not.toMatch(pattern);
    }
  });

  it("leaves the signature and medical semantics where it found them", async () => {
    const unacknowledged = await openLink();
    expect(
      await redirectedTo(() =>
        completeWaiverAction(
          unacknowledged.token,
          signedForm(unacknowledged.shop, { signerName: unacknowledged.person.fullName }),
        ),
      ),
    ).toMatch(new RegExp(`^/waivers/${unacknowledged.token}\\?error=invalid&field=acknowledged&`));

    const questionnaire = questionnaireForJurisdiction(unacknowledged.shop.jurisdiction);
    const firstPrimary = questionnaire.questions.find((question) => !question.parentId)?.id;
    expect(firstPrimary).toBeDefined();
    const incomplete = await openLink();
    expect(
      await redirectedTo(() =>
        completeWaiverAction(
          incomplete.token,
          signedForm(
            incomplete.shop,
            { signerName: incomplete.person.fullName, acknowledged: "on" },
            (id) => id === firstPrimary,
          ),
        ),
      ),
    ).toMatch(new RegExp(`^/waivers/${incomplete.token}\\?error=invalid&field=medical&at=\\w+$`));
    expect(vi.mocked(completeWaiver)).not.toHaveBeenCalled();
    for (const { recordId } of [unacknowledged, incomplete])
      expect(await recordStatus(recordId)).toBe("pending");

    const writerRefuses = await openLink();
    vi.mocked(completeWaiver).mockResolvedValueOnce({ ok: false, reason: "invalid_medical" });
    expect(
      await redirectedTo(() =>
        completeWaiverAction(
          writerRefuses.token,
          signedForm(writerRefuses.shop, {
            signerName: writerRefuses.person.fullName,
            acknowledged: "on",
          }),
        ),
      ),
    ).toMatch(
      new RegExp(`^/waivers/${writerRefuses.token}\\?error=invalid&field=medical&at=\\w+$`),
    );
    const [call] = vi.mocked(completeWaiver).mock.calls;
    expect(call?.[2]).toMatchObject({ agreed: true, signerName: writerRefuses.person.fullName });
    expect(call?.[2].medicalAnswers?.questionnaireId).toBe(questionnaire.id);
  });
});

describe("a held seat's release", () => {
  it("draws no form before the signer on file is read", async () => {
    const open = await bookedSeat("Morgan Open");
    const counter = await issueCounterLink(open.db, {
      shopId: open.shop.id,
      bookingId: open.bookingId,
    });
    await openOnDevice(open.db, counter.token);
    const device = claimedDevice(counter.token);
    if (!device) throw new Error("counter link not claimed");
    cookieJar.set("diveday_counter_device", device);
    expect(await renderWaiverPage(counter.token)).toContain("Morgan Open");
    expect(vi.mocked(getWaiverSignerOnFile)).toHaveBeenCalled();
    expect(await renderThreadWaiverPage(open.readiness)).toContain("Morgan Open");

    vi.mocked(getWaiverSignerOnFile).mockClear();
    await open.hold();
    expect(await renderWaiverPage(counter.token)).not.toContain("Morgan Open");
    expect(await redirectedTo(() => renderThreadWaiverPage(open.readiness))).toBe(
      `/ready/${open.readiness}`,
    );
    expect(vi.mocked(getWaiverSignerOnFile)).not.toHaveBeenCalled();
  });

  it("sends every thread state but an open or signed release back before the form", async () => {
    const seat = await bookedSeat("Casey Between");
    await issueCounterLink(seat.db, { shopId: seat.shop.id, bookingId: seat.bookingId });
    expect(await renderThreadWaiverPage(seat.readiness)).toContain("Casey Between");
    vi.mocked(getWaiverSignerOnFile).mockClear();
    const waivers = await import("@/db/waivers/waivers");
    const actualKey = waivers.threadWaiverKey;
    const keys: unknown[] = [];
    const spy = vi.spyOn(waivers, "threadWaiverKey").mockImplementationOnce(async (...args) => {
      const key = await actualKey(...args);
      keys.push(key);
      await seat.hold();
      return key;
    });
    expect(await redirectedTo(() => renderThreadWaiverPage(seat.readiness))).toBe(
      `/ready/${seat.readiness}`,
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(keys).toEqual([expect.objectContaining({ bookingId: seat.bookingId })]);
    expect(vi.mocked(getWaiverSignerOnFile)).not.toHaveBeenCalled();
  });
});

describe("the diver's own locale", () => {
  it("is recorded only after the draft or the signature is taken", async () => {
    const refusedDraft = await openLink();
    vi.mocked(recordWaiverDraft).mockResolvedValueOnce(false);
    expect(
      await redirectedTo(() =>
        saveWaiverDraftAction(
          refusedDraft.token,
          signedForm(refusedDraft.shop, { signerName: "Half Way" }),
        ),
      ),
    ).toBe(`/waivers/${refusedDraft.token}?error=unavailable`);
    expect((await personOnFile(refusedDraft.person.id)).locale).toBeNull();

    const refusedSignature = await openLink();
    await redirectedTo(() =>
      completeWaiverAction(
        refusedSignature.token,
        signedForm(refusedSignature.shop, {
          signerName: "Somebody Else Entirely",
          acknowledged: "on",
        }),
      ),
    );
    expect(await recordStatus(refusedSignature.recordId)).toBe("pending");
    expect((await personOnFile(refusedSignature.person.id)).locale).toBeNull();

    const draft = await openLink();
    await redirectedTo(() =>
      saveWaiverDraftAction(draft.token, signedForm(draft.shop, { signerName: "Half Way" })),
    );
    expect((await personOnFile(draft.person.id)).locale).toBe("es-ES");

    const signature = await openLink();
    await redirectedTo(() =>
      completeWaiverAction(
        signature.token,
        signedForm(signature.shop, { signerName: signature.person.fullName, acknowledged: "on" }),
      ),
    );
    expect(await recordStatus(signature.recordId)).not.toBe("pending");
    expect((await personOnFile(signature.person.id)).locale).toBe("es-ES");
  });
});
