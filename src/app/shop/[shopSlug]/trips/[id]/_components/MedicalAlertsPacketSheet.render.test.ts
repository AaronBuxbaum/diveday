import { and, eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PrintedMedicalAlerts } from "@/db/safety/medical-alerts";
import { trips } from "@/db/schema";
import { DEMO_MEDICAL_ALERT_TRIP } from "@/db/seed/medical-alert";
import { staffTranslator } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { cookieJar } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { CrewRollCall } from "../manifest/_components/CrewRollCall";
import { DiverRollCall } from "../manifest/_components/DiverRollCall";
import { ManifestPaper } from "../manifest/_components/ManifestPaper";
import { PrintedBoatPaper } from "../manifest/_components/PrintedBoatProcedure";
import { PrintedSoulsOnBoard } from "../manifest/_components/PrintedSoulsOnBoard";

const ctx = fileScopedShopContext();
const steps = vi.hoisted(() => ({ log: [] as string[] }));

vi.mock("next/headers", () => {
  const jar = cookieJar();
  return {
    headers: async () => new Headers({ "sec-fetch-site": "same-origin", host: "app.diveday.test" }),
    cookies: async () => jar,
  };
});
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", async () => {
  const base = await (await import("@/test/staff-session")).sessionMockOverStaffSession();
  const requireShopSurface = vi.fn(async (shopSlug: string) => ({
    ...(await base.requireShopSurface(shopSlug)),
    shop: ctx.shop,
  }));
  return { ...base, requireShopSurface };
});
vi.mock("@/db/safety/medical-alerts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/safety/medical-alerts")>();
  return {
    ...actual,
    readMedicalAlertsForPrint: vi.fn(
      async (...args: Parameters<typeof actual.readMedicalAlertsForPrint>) => {
        steps.log.push("read");
        return actual.readMedicalAlertsForPrint(...args);
      },
    ),
    recordMedicalAlertsPrint: vi.fn(
      async (...args: Parameters<typeof actual.recordMedicalAlertsPrint>) => {
        steps.log.push("record");
        return actual.recordMedicalAlertsPrint(...args);
      },
    ),
  };
});
vi.mock("./packet/TripPacket", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./packet/TripPacket")>();
  return {
    ...actual,
    readTripPacket: vi.fn(async (...args: Parameters<typeof actual.readTripPacket>) => {
      steps.log.push("packet");
      const packet = await actual.readTripPacket(...args);
      if (packet.status === "missing") return packet;
      return {
        ...packet,
        sheets: (lead?: unknown) => {
          steps.log.push("sheets");
          return packet.sheets(lead as never);
        },
      };
    }),
  };
});
vi.mock("@/features/trips/trip-page", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/trips/trip-page")>();
  return { ...actual, readTripPage: vi.fn(actual.readTripPage) };
});

const { getDb } = await import("@/db/client");
const { requireStaffSession, requireShopSurface } = await import("@/features/accounts/session");
const { readMedicalAlertsForPrint, recordMedicalAlertsPrint } = await import(
  "@/db/safety/medical-alerts"
);
const { readTripPacket } = await import("./packet/TripPacket");
const { readTripPage } = await import("@/features/trips/trip-page");
const { MedicalAlertsPacketSheet } = await import("./MedicalAlertsPacketSheet");
const { departureStateOf } = await import("./departure-states");
const { default: TripPage } = await import("../page");

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

const t = staffTranslator("en-US");

function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as Element;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

function textsIn(node: unknown, found: string[] = []): string[] {
  if (typeof node === "string") found.push(node);
  else if (Array.isArray(node)) for (const child of node) textsIn(child, found);
  else if (node !== null && typeof node === "object" && "props" in node) {
    for (const value of Object.values((node as Element).props ?? {})) textsIn(value, found);
  }
  return found;
}

async function alertDeparture() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const [departure] = await db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, shop.id), eq(trips.title, DEMO_MEDICAL_ALERT_TRIP)))
    .limit(1);
  if (!departure) throw new Error("seeded alert departure missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  );
  vi.mocked(readMedicalAlertsForPrint).mockClear();
  vi.mocked(recordMedicalAlertsPrint).mockClear();
  vi.mocked(readTripPacket).mockClear();
  vi.mocked(readTripPage).mockClear();
  vi.mocked(requireShopSurface).mockClear();
  steps.log = [];
  const open = () => MedicalAlertsPacketSheet({ shopSlug: shop.slug, tripId: departure.id });
  return { tripId: departure.id, owner, open };
}

async function readPrinted(): Promise<PrintedMedicalAlerts> {
  const read = await vi.mocked(readMedicalAlertsForPrint).mock.results[0]?.value;
  if (!read?.ok) throw new Error("the words were not read");
  return read.printed;
}

describe("the print with medical alerts", () => {
  it("prints its own title, never the plain packet's (domain review 1, S3)", async () => {
    const { open } = await alertDeparture();
    const sheet = (await open()) as Element;
    const title = t("manifest.medicalAlertsPrintedTitle");
    const plain = t("shared.printPacket.title");
    expect(title).not.toBe(plain);
    const headings = everyElement(sheet).filter((element) => element.type === "h1");
    expect([...new Set(headings)].map((heading) => heading.props.children)).toEqual([title]);
    expect(textsIn(sheet)).not.toContain(plain);
    const printOnly = sheet.props.printOnly as Element;
    expect(everyElement(printOnly).filter((element) => element.type === "h1")).toHaveLength(1);

    vi.mocked(readTripPacket).mockImplementationOnce(async () => ({
      status: "changed",
      sheets: () => null,
    }));
    const changed = (await open()) as Element;
    expect(changed.props.printOnly).toBeUndefined();
    expect(textsIn(changed)).not.toContain(title);
  });

  it("asks the server for the words, refuses with a 404, and only then composes the packet", async () => {
    const { open, owner, tripId } = await alertDeparture();
    await open();
    expect(vi.mocked(readMedicalAlertsForPrint).mock.calls).toEqual([
      [ctx.db, { shopId: ctx.shop.id, tripId, printerId: owner }],
    ]);
    const printed = await readPrinted();
    expect(printed.texts.size).toBeGreaterThan(0);
    const handed = vi
      .mocked(readTripPacket)
      .mock.calls.map(([props]) => props.printedMedicalAlerts);
    expect(handed).toHaveLength(1);
    expect(handed[0]).toBe(printed);

    for (const reason of ["forbidden", "not_found"] as const) {
      await alertDeparture();
      vi.mocked(readMedicalAlertsForPrint).mockResolvedValueOnce({ ok: false, reason });
      await expect(open()).rejects.toThrow("NOT_FOUND");
      expect(readTripPacket).not.toHaveBeenCalled();
      expect(recordMedicalAlertsPrint).not.toHaveBeenCalled();
    }
  });

  it("records the print only once the packet is known to be printable, and before it renders (issue #3727)", async () => {
    const { open } = await alertDeparture();
    await open();
    expect(steps.log).toEqual(["read", "packet", "record", "sheets"]);

    await alertDeparture();
    vi.mocked(readTripPacket).mockImplementationOnce(async () => {
      steps.log.push("packet");
      return { status: "missing" };
    });
    await expect(open()).rejects.toThrow("NOT_FOUND");
    expect(steps.log).toEqual(["read", "packet"]);

    await alertDeparture();
    vi.mocked(readTripPacket).mockImplementationOnce(async () => {
      steps.log.push("packet");
      return {
        status: "changed",
        sheets: () => {
          steps.log.push("sheets");
          return null;
        },
      };
    });
    await open();
    expect(steps.log).toEqual(["read", "packet", "sheets"]);

    await alertDeparture();
    vi.mocked(recordMedicalAlertsPrint).mockImplementationOnce(async () => {
      steps.log.push("record");
      return { ok: false };
    });
    await expect(open()).rejects.toThrow("NOT_FOUND");
    expect(steps.log).toEqual(["read", "packet", "record"]);
  });

  it("composes the manifest as paper, and the paper rows still carry the words (B03)", async () => {
    const { tripId } = await alertDeparture();
    const paperOf = async (printedMedicalAlerts?: PrintedMedicalAlerts) => {
      const packet = await readTripPacket({
        shopSlug: ctx.shop.slug,
        shop: ctx.shop,
        session: await requireStaffSession(),
        tripId,
        locale: "en-US",
        t,
        printedMedicalAlerts,
      });
      if (packet.status === "missing") throw new Error("the packet found no departure");
      const papers = everyElement(packet.sheets()).filter(
        (element) => element.type === ManifestPaper,
      );
      expect(papers).toHaveLength(1);
      const drawn = ManifestPaper(papers[0]?.props as Parameters<typeof ManifestPaper>[0]);
      const of = (type: unknown) => everyElement(drawn).filter((element) => element.type === type);
      expect(of(PrintedSoulsOnBoard)).toHaveLength(1);
      expect(of(PrintedBoatPaper)).toHaveLength(1);
      const crew = of(CrewRollCall);
      expect(crew.map((list) => list.props.paper)).toEqual([true]);
      const divers = of(DiverRollCall);
      expect(divers).toHaveLength(1);
      const context = divers[0]?.props.context as Props;
      expect(context.paper).toBe(true);
      return context.printedMedicalAlerts;
    };
    const printed = {
      texts: new Map([["seat", "Asthma: inhaler in the dry box"]]),
      printedBy: "Dana",
      printedAt: new Date(0),
    };
    expect(await paperOf(printed)).toBe(printed);
    expect(await paperOf(undefined)).toBeUndefined();
  });
});

describe("the departure's print states (issue 2736)", () => {
  it("routes every packet print state through the audited medical-inclusive sheet", async () => {
    const { tripId } = await alertDeparture();
    for (const print of ["", "1", "medical-alerts", "packet"]) {
      const state = (await departureStateOf(ctx.shop.slug, tripId, { print })) as Element;
      expect(state.type).toBe(MedicalAlertsPacketSheet);
      expect(state.props).toEqual({ shopSlug: ctx.shop.slug, tripId });
    }
    expect(await departureStateOf(ctx.shop.slug, tripId, {})).toBeNull();
  });

  it("is reached from the trip id the page has already parsed, never a route of its own", async () => {
    const { tripId } = await alertDeparture();
    const open = (id: string) =>
      TripPage({
        params: Promise.resolve({ shopSlug: ctx.shop.slug, id }),
        searchParams: Promise.resolve({ print: "1" }),
      });
    await expect(open("not-a-trip")).rejects.toThrow("NOT_FOUND");
    expect(requireShopSurface).not.toHaveBeenCalled();
    const state = (await open(tripId)) as Element;
    expect(state.type).toBe(MedicalAlertsPacketSheet);
    expect(state.props).toEqual({ shopSlug: ctx.shop.slug, tripId });
    expect(requireShopSurface).toHaveBeenCalledTimes(1);
    expect(readTripPage).not.toHaveBeenCalled();
  });
});
