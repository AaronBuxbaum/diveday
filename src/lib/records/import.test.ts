import { describe, expect, it } from "vitest";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { prepareContactImport } from "@/test/import-fixture";
import { text } from "@/test/narrow";
import {
  IMPORT_FIELDS,
  importedPaymentDirection,
  importedPaymentHistoryDedupeKey,
  isTechnicalCertName,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CELL_LENGTH,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  normalizeLevel,
  parseImportedMoney,
  priorVisitDedupeKey,
} from "./import";

describe("normalizeLevel", () => {
  it("never reads an Assistant Instructor card as the instructor rung", () => {
    expect(normalizeLevel("Assistant Instructor")).toBe("divemaster");
    expect(normalizeLevel("PADI AI")).toBe("divemaster");
    expect(normalizeLevel("Open Water Scuba Instructor")).toBe("instructor");
  });

  it("maps agency dialects onto ladder rungs, advanced before open water", () => {
    expect(normalizeLevel("Advanced Open Water")).toBe("advanced_open_water");
    expect(normalizeLevel("AOW")).toBe("advanced_open_water");
    expect(normalizeLevel("Advanced Adventurer")).toBe("advanced_open_water"); // SSI's AOW
    expect(normalizeLevel("Advanced")).toBe("advanced_open_water");
    expect(normalizeLevel("Open Water Diver")).toBe("open_water");
    expect(normalizeLevel("OW")).toBe("open_water");
    expect(normalizeLevel("Rescue Diver")).toBe("rescue");
    expect(normalizeLevel("Divemaster")).toBe("divemaster");
    expect(normalizeLevel("Master Scuba Diver")).toBeNull();
    expect(normalizeLevel("")).toBeNull();
  });

  it("never reads a technical rating as a nearby recreational rung", () => {
    // The defect this closes: a bare /advanced/ rule read TDI Advanced Nitrox —
    // a decompression-adjacent gas certification — as Advanced Open Water, and a
    // ladder card clears its gate on `status` alone, so that handed a technical
    // diver's gas ticket a verified recreational clearance two rungs up.
    expect(normalizeLevel("Advanced Nitrox")).toBeNull();
    expect(normalizeLevel("TDI Advanced Nitrox Diver")).toBeNull();
    expect(normalizeLevel("Advanced Trimix")).toBeNull();
    expect(normalizeLevel("Helitrox Decompression Procedures")).toBeNull();
    expect(normalizeLevel("CCR Air Diluent")).toBeNull();
    expect(normalizeLevel("Full Cave")).toBeNull();
    expect(normalizeLevel("Intro to Tech")).toBeNull();
    expect(normalizeLevel("Extended Range")).toBeNull();
    expect(normalizeLevel("Advanced Sidemount")).toBeNull();
    // And the recreational rungs still resolve — the guard is not a blanket
    // refusal of anything with "advanced" in it.
    expect(normalizeLevel("Advanced Open Water Diver")).toBe("advanced_open_water");
  });

  it("names a technical rating so the reason can be shown, and doesn't over-claim", () => {
    expect(isTechnicalCertName("Advanced Nitrox")).toBe(true);
    expect(isTechnicalCertName("Full Cave Diver")).toBe(true);
    // A recreational specialty is not "technical" — it just isn't a rung, and
    // gets the ordinary "isn't a level we gate on" note instead.
    expect(isTechnicalCertName("Sidemount")).toBe(false);
    expect(isTechnicalCertName("Advanced Open Water")).toBe(false);
    expect(isTechnicalCertName("Rescue Diver")).toBe(false);
  });
});

describe("prepareContactImport — mapping", () => {
  it("maps every field from its own name, so no field shadows another", () => {
    // Header matching walks IMPORT_FIELDS in order and takes the first field
    // that claims a header, so an alias shared between two fields would make the
    // later one unreachable — silently, and with the shop's column landing on the
    // wrong thing. A file whose headers are exactly the canonical field names
    // must therefore map each one to itself, all of them, none swallowed.
    const headers = IMPORT_FIELDS.join(",");
    const prepared = prepareContactImport(`${headers}\n${IMPORT_FIELDS.map(() => "x").join(",")}`);
    expect(prepared.fatal).toBeNull();
    expect(prepared.mapping.map((m) => m.field)).toEqual([...IMPORT_FIELDS]);
    expect(prepared.unmappedColumns).toEqual([]);
  });

  it("auto-maps rival header dialects and flags medical + unmapped columns", () => {
    const csv = [
      "First Name,Last Name,E-mail,Cell,Cert Level,Cert Number,Medical Notes,Loyalty Tier",
      "Ada,Lovelace,ada@example.com,305-555-0101,Open Water,OW-1,none,gold",
    ].join("\n");
    const prepared = prepareContactImport(csv);
    expect(prepared.fatal).toBeNull();
    const fields = prepared.mapping.map((m) => m.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        "first_name",
        "last_name",
        "email",
        "phone",
        "certification_level",
        "certification_number",
      ]),
    );
    expect(prepared.ignoredMedicalColumns).toContain("Medical Notes");
    expect(prepared.unmappedColumns).toContain("Loyalty Tier");
  });

  it("is fatal when no name column is present", () => {
    const prepared = prepareContactImport("email,phone\nada@example.com,305");
    expect(prepared.fatal?.code).toBe("no_name_column");
    expect(prepared.rows).toHaveLength(0);
  });

  it("assembles a full name from first + last", () => {
    const prepared = prepareContactImport("first_name,last_name\nGrace,Hopper");
    expect(prepared.rows[0]).toMatchObject({ fullName: "Grace Hopper", action: "import" });
  });
});

describe("prepareContactImport — explicit bounds (CR-016)", () => {
  it("rejects a file over the byte limit with a friendly reason and no rows", () => {
    const oversizedName = "x".repeat(MAX_IMPORT_BYTES + 1);
    const prepared = prepareContactImport(`full_name\n${oversizedName}`);
    expect(prepared.fatal?.code).toBe("file_too_large");
    expect(prepared.rows).toHaveLength(0);
  });

  it("rejects a file with more columns than the limit", () => {
    const headers = Array.from({ length: MAX_IMPORT_COLUMNS + 1 }, (_, i) => `col${i}`).join(",");
    const prepared = prepareContactImport(`full_name,${headers}\nAda,x`);
    expect(prepared.fatal?.code).toBe("too_many_columns");
  });

  it("rejects a file with more rows than the limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `Diver ${i}`).join("\n");
    const prepared = prepareContactImport(`full_name\n${rows}`);
    expect(prepared.fatal?.code).toBe("too_many_rows");
    expect(prepared.rows).toHaveLength(0);
  });

  it("accepts a file right at the row limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `Diver ${i}`).join("\n");
    const prepared = prepareContactImport(`full_name\n${rows}`);
    expect(prepared.fatal).toBeNull();
    expect(prepared.rows).toHaveLength(MAX_IMPORT_ROWS);
  });

  it("rejects a single cell over the length limit instead of silently truncating it", () => {
    const hugeCell = "x".repeat(MAX_IMPORT_CELL_LENGTH + 1);
    const prepared = prepareContactImport(`full_name\n${hugeCell}`);
    expect(prepared.fatal?.code).toBe("cell_too_long_row");
    expect(prepared.rows).toHaveLength(0);
  });
});

describe("prepareContactImport — rental sizes every fit form can re-submit (#1754)", () => {
  // The importer was the one door onto the four size columns with no cap at
  // all, while both writers of `rental_fit_profiles` re-post whatever is
  // stored and cap it at `RENTAL_FIT_TEXT_LIMITS.size`. An over-long imported
  // size therefore made that diver's fit unsaveable from the staff editor and
  // the `/ready` gear form alike, on forms where every visible box read right.
  const noteFiledAsASize = "Medium Large, long torso, prefers 5mm not 3mm";

  it("declines a size longer than a fit form can hold, and says so on the report", () => {
    expect(noteFiledAsASize.length).toBeGreaterThan(RENTAL_FIT_TEXT_LIMITS.size);
    const prepared = prepareContactImport(
      `full_name,wetsuit_size\nOverlong Olive,"${noteFiledAsASize}"`,
    );
    const row = prepared.rows[0];
    expect(row?.sizes.wetsuitSize).toBeNull();
    // The column is named, and the value quoted back is bounded: the staffer
    // running the import is the one person who can set the size by hand, and
    // what they need is which cell on which row — the file itself is open in
    // front of them. Unbounded, four size
    // columns over sixty previewed rows was a quarter of a megabyte of warning
    // text in one table column.
    expect(row?.issues).toEqual(
      expect.arrayContaining([
        {
          level: "warning",
          code: "size_too_long",
          params: { field: "wetsuit_size", value: noteFiledAsASize },
        },
      ]),
    );
  });

  it("quotes back only the head of a chatty cell, and names its column", () => {
    // A prior system's notes field mapped onto a size column. Sixty rows of
    // this in a preview is why the echo is bounded at all.
    const essay = `Medium Large ${"and a further remark ".repeat(20)}`.trim();
    const prepared = prepareContactImport(`full_name,bcd_size\nChatty Chris,"${essay}"`);
    const echoed = prepared.rows[0]?.issues.find((i) => i.code === "size_too_long")?.params?.value;
    expect(echoed).toBe(`${essay.slice(0, 60)}…`);
    expect(echoed?.length).toBe(61);
    // Twenty characters past the size cap, so any value that could have been a
    // size is shown whole and only what is too long to be one is cut.
    expect(essay.slice(0, 60).length).toBeGreaterThan(RENTAL_FIT_TEXT_LIMITS.size);
    // One sentence per column, so a row with three unusable cells says which
    // piece to re-enter three different ways.
    expect(prepared.rows[0]?.issues[0]?.params?.field).toBe("bcd_size");
  });

  it("holds a size right at the cap, and never truncates one past it", () => {
    const atTheCap = "M".repeat(RENTAL_FIT_TEXT_LIMITS.size);
    const oneOver = "L".repeat(RENTAL_FIT_TEXT_LIMITS.size + 1);
    const prepared = prepareContactImport(
      `full_name,bcd_size,fin_size\nEdge Eddie,${atTheCap},${oneOver}`,
    );
    expect(prepared.rows[0]?.sizes.bcdSize).toBe(atTheCap);
    // Not `oneOver.slice(0, 40)`: a cut-off size is a plausible-looking wrong
    // size that reaches the packing list verbatim, while a size DiveDay does
    // not hold is a gap `rentalFitCompleteness` already chases.
    expect(prepared.rows[0]?.sizes.finSize).toBeNull();
  });

  it("bounds the boot column too, the one no form re-submits on its own", () => {
    // `boot_size` has no box of its own on the staff editor — it is written
    // from the one shoe-size answer — so an over-long value there is the
    // quietest of the four and needs the boundary most.
    const prepared = prepareContactImport(`full_name,boot_size\nQuiet Quinn,"${noteFiledAsASize}"`);
    expect(prepared.rows[0]?.sizes.bootSize).toBeNull();
    expect(prepared.rows[0]?.issues.filter((i) => i.code === "size_too_long")).toHaveLength(1);
  });

  it("raises one warning per over-long cell, not one for the row", () => {
    const prepared = prepareContactImport(
      [
        "full_name,bcd_size,wetsuit_size,boot_size,fin_size",
        `Four Fiona,"${noteFiledAsASize}","${noteFiledAsASize}",9,"${noteFiledAsASize}"`,
      ].join("\n"),
    );
    const raised = prepared.rows[0]?.issues.filter((i) => i.code === "size_too_long");
    expect(raised).toHaveLength(3);
    // And each names its own column. Three warnings that read identically tell
    // a staffer nothing about which piece to go and set (`dive-domain-expert`
    // review); every sibling warning in this file names its field.
    expect(raised?.map((issue) => issue.params?.field)).toEqual([
      "bcd_size",
      "wetsuit_size",
      "fin_size",
    ]);
    expect(prepared.rows[0]?.sizes.bootSize).toBe("9");
  });

  it("stays quiet about a row that carries no sizes at all", () => {
    const prepared = prepareContactImport("full_name,email\nPlain Pat,pat@example.com");
    expect(prepared.rows[0]?.issues.some((i) => i.code === "size_too_long")).toBe(false);
  });
});

describe("prepareContactImport — prior visits", () => {
  const bookingsExport = [
    "customer_name,email,booking_date,tour_name,booking_status,total,booking_id",
    "Hana Kobayashi,hana@example.com,2024-05-11,Two-tank Molasses Reef,Completed,$165.00,CCD-1",
    "Hana Kobayashi,hana@example.com,2025-02-02,Night dive Benwood,Cancelled,$95.00,CCD-2",
    "Sam Reed,sam@example.com,2025-06-30,Discover Scuba,Completed,$120.00,CCD-3",
  ].join("\n");

  it("reads a one-row-per-booking export as people, their visits, and separate source payment history", () => {
    const prepared = prepareContactImport(bookingsExport);
    // Two people; Hana's second booking is a merge row, not a duplicate person.
    expect(prepared.totals.importable).toBe(2);
    expect(prepared.totals.merged).toBe(1);
    expect(prepared.totals.withVisit).toBe(3);
    expect(prepared.totals.withPaymentHistory).toBe(3);
    expect(prepared.rows[1].action).toBe("merge");
    expect(prepared.rows[1].visit?.title).toBe("Night dive Benwood");
  });

  it("carries the source's status word and money text verbatim", () => {
    const [first] = prepareContactImport(bookingsExport).rows;
    expect(first.visit).toMatchObject({
      visitedOn: "2024-05-11",
      title: "Two-tank Molasses Reef",
      statusLabel: "Completed",
      amountLabel: "$165.00",
      sourceReference: "CCD-1",
    });
    expect(first.paymentHistory).toMatchObject({
      occurredOn: "2024-05-11",
      direction: "payment",
      statusLabel: "Completed",
      amountLabel: "$165.00",
      sourceReference: "CCD-1",
    });
  });

  it("keeps a canceled booking rather than dropping it", () => {
    // The row is history either way; hiding it would misstate what the old
    // system held, and counting it as a dive would invent one. It comes in
    // carrying the word "Cancelled" and the profile renders that.
    const cancelled = prepareContactImport(bookingsExport).rows[1];
    expect(cancelled.visit?.statusLabel).toBe("Cancelled");
    // Cancelled only tells us this was not an ordinary settled payment. The
    // source row remains visible, but it cannot affect a financial aggregate.
    expect(cancelled.paymentHistory?.direction).toBe("unknown");
  });

  it("reads the date formats a real export writes, not just ISO", () => {
    const csv = [
      "full_name,email,trip_date,trip_name",
      "US Locale,us@example.com,05/04/2024,Reef",
      "Day First,day@example.com,25/12/2024,Reef",
      "Written Out,out@example.com,4-May-2024,Reef",
    ].join("\n");
    const rows = prepareContactImport(csv).rows;
    expect(rows[0].visit?.visitedOn).toBe("2024-05-04");
    expect(rows[1].visit?.visitedOn).toBe("2024-12-25");
    expect(rows[2].visit?.visitedOn).toBe("2024-05-04");
  });

  it("declines a visit it cannot date rather than inventing one", () => {
    const csv = [
      "full_name,email,visit_date,trip_name",
      "No Date,nodate@example.com,sometime last summer,Reef",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.visit).toBeNull();
    // The diver still imports — one unreadable date is not a reason to drop a person.
    expect(row.action).toBe("import");
    expect(row.issues.some((issue) => issue.code === "visit_date_unreadable")).toBe(true);
  });

  it("says so when a row names a booking but carries no date column at all", () => {
    const csv = ["full_name,email,tour_name,total", "No Date,nd@example.com,Reef,$100"].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.visit).toBeNull();
    expect(row.issues.some((issue) => issue.code === "visit_no_date")).toBe(true);
  });

  it("never builds a visit from a skipped row", () => {
    const csv = [
      "full_name,email,visit_date,tour_name",
      ",noname@example.com,2024-05-11,Reef",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.action).toBe("skip");
    expect(row.visit).toBeNull();
  });

  it("lets specific columns win their headers over the generic visit aliases", () => {
    // "status" belongs to certification_status and "date signed" to the waiver,
    // even though the visit field lists generic aliases of its own.
    const csv = [
      "full_name,email,certification_number,status,date_signed,waiver_accepted,visit_date",
      "Both,both@example.com,PADI-1,verified,2024-02-02,yes,2024-05-11",
    ].join("\n");
    const prepared = prepareContactImport(csv);
    const fields = Object.fromEntries(prepared.mapping.map((m) => [m.header, m.field]));
    expect(fields.status).toBe("certification_status");
    expect(fields.date_signed).toBe("waiver_signed_at");
    expect(fields.visit_date).toBe("visit_date");
  });
});

describe("prepareContactImport — imported payment and receipt history", () => {
  it("keeps explicit financial fields separate from a generic booking row", () => {
    const csv = [
      "full_name,email,payment_date,payment_status,payment_amount,payment_currency,payment_direction,payment_reference,receipt_number,receipt_url,stripe_invoice_id",
      "Rosa Receipt,rosa@example.com,2024-05-11,Settled,165.00,USD,payment,pay_42,receipt_42,/import-receipts/receipt.pdf,in_42",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.visit).toBeNull();
    expect(row.paymentHistory).toMatchObject({
      occurredOn: "2024-05-11",
      direction: "payment",
      statusLabel: "Settled",
      amountLabel: "165.00",
      currencyLabel: "USD",
      paymentReference: "pay_42",
      receiptReference: "receipt_42",
      receiptDocumentUrl: "/import-receipts/receipt.pdf",
      stripeReference: "in_42",
    });
  });

  it("drops source payment history without a usable date rather than inventing one", () => {
    const [row] = prepareContactImport(
      "full_name,payment_amount,payment_currency\nNo Date,165.00,USD",
    ).rows;
    expect(row.action).toBe("import");
    expect(row.paymentHistory).toBeNull();
    expect(row.issues.some((issue) => issue.code === "payment_history_no_date")).toBe(true);
  });

  it("does not map card-number or reusable-payment fields", () => {
    const prepared = prepareContactImport(
      "full_name,card_number,cvc,payment_method_id\nNo Credentials,4242424242424242,123,pm_secret",
    );
    expect(prepared.mapping.map((entry) => entry.field)).toEqual(["full_name"]);
    expect(prepared.unmappedColumns).toEqual(["card_number", "cvc", "payment_method_id"]);
  });
});

describe("imported payment evidence helpers", () => {
  it("classifies only clear source directions", () => {
    expect(
      importedPaymentDirection({
        directionLabel: "payment",
        statusLabel: null,
        amountLabel: "165",
      }),
    ).toBe("payment");
    expect(
      importedPaymentDirection({
        directionLabel: null,
        statusLabel: "Refunded",
        amountLabel: "95",
      }),
    ).toBe("refund");
    expect(
      importedPaymentDirection({
        directionLabel: null,
        statusLabel: "Cancelled",
        amountLabel: "95",
      }),
    ).toBe("unknown");
  });

  it("parses a source amount only with an unambiguous currency", () => {
    expect(parseImportedMoney("$165.00", null, "usd")).toEqual({
      amountCents: 16_500,
      currency: "usd",
    });
    expect(parseImportedMoney("US$165.00", null, "cad")).toEqual({
      amountCents: 16_500,
      currency: "usd",
    });
    expect(parseImportedMoney("160,00 €", null, "usd")).toEqual({
      amountCents: 16_000,
      currency: "eur",
    });
    expect(parseImportedMoney("165", null, "usd")).toBeNull();
    expect(parseImportedMoney("$165.00", null, "eur")).toBeNull();
    expect(parseImportedMoney("€165.00", "USD", "usd")).toBeNull();
    // The field is a Postgres integer. Keep an oversized source amount on its
    // unverified row rather than letting it abort the whole import on insert.
    expect(parseImportedMoney("USD 21474836.48", null, "usd")).toBeNull();
  });

  it("keeps independently referenced receipts distinct and makes re-imports stable", () => {
    const base = {
      occurredOn: "2024-05-11",
      direction: "payment" as const,
      title: "Reef",
      statusLabel: "Settled",
      amountLabel: "$165.00",
      paymentReference: null,
      receiptReference: "receipt_42",
      receiptDocumentUrl: null,
      sourceReference: null,
      stripeReference: null,
    };
    expect(importedPaymentHistoryDedupeKey(base)).toBe("receipt:receipt_42");
    expect(importedPaymentHistoryDedupeKey(base)).toBe(
      importedPaymentHistoryDedupeKey({ ...base }),
    );
  });
});

describe("priorVisitDedupeKey", () => {
  const visit: Parameters<typeof priorVisitDedupeKey>[0] = {
    visitedOn: "2024-05-11",
    title: "Two-tank",
    amountLabel: "$165.00",
    sourceReference: null,
  };

  it("keys on the source's booking reference when there is one", () => {
    expect(priorVisitDedupeKey({ ...visit, sourceReference: "CCD-1" })).toBe("ref:ccd-1");
    // Case and padding in the old system's id must not mint a second visit.
    expect(priorVisitDedupeKey({ ...visit, sourceReference: " ccd-1 " })).toBe("ref:ccd-1");
  });

  it("keys on the row's own content when the export carries no reference", () => {
    expect(priorVisitDedupeKey(visit)).toBe("row:2024-05-11|two-tank|$165.00");
  });

  it("separates two same-day bookings that differ in what they were", () => {
    const morning = priorVisitDedupeKey({ ...visit, title: "Two-tank AM" });
    const afternoon = priorVisitDedupeKey({ ...visit, title: "Two-tank PM" });
    expect(morning).not.toBe(afternoon);
  });

  it("collapses two indistinguishable same-day rows, as documented", () => {
    // The accepted trade-off: with no reference there is nothing to tell a real
    // duplicate booking from the same file imported twice, and silently doubling
    // a diver's history is the worse of the two errors.
    expect(priorVisitDedupeKey(visit)).toBe(priorVisitDedupeKey({ ...visit }));
  });
});

describe("prepareContactImport — independent boot and fin sizes", () => {
  it("preserves each imported size without filling in an unanswered piece", () => {
    const row = prepareContactImport(
      "full_name,email,boot_size,fin_size\nCasey Diver,casey@example.test,EU 39,XL",
    ).rows[0];
    expect(row?.sizes).toMatchObject({ bootSize: "EU 39", finSize: "XL" });
    expect(row?.issues).toEqual([]);
    const finsOnly = prepareContactImport(
      "full_name,email,fin_size\nCasey Diver,casey@example.test,XL",
    ).rows[0];
    expect(finsOnly?.sizes).toMatchObject({ bootSize: null, finSize: "XL" });
    const bootsOnly = prepareContactImport(
      "full_name,email,boot_size\nCasey Diver,casey@example.test,EU 39",
    ).rows[0];
    expect(bootsOnly?.sizes).toMatchObject({ bootSize: "EU 39", finSize: null });
  });
});

/**
 * **Every echoed cell is bounded, not only the size ones**.
 *
 * The bound was added for the size warning after a `security-reviewer` pass:
 * four size columns over sixty previewed rows, each echoing a 2,000-character
 * cell, is a quarter of a megabyte of warning text in one table column. The
 * four date warnings beside it were the same arithmetic with a different
 * column, and a prior system's free-text notes mapped onto a date column is not
 * exotic — that is exactly how the size one was found.
 */
describe("prepareContactImport — a declined cell is quoted, not reproduced (#1808)", () => {
  const longCell = "not a date, ".repeat(40);
  const issueFor = (csv: string, code: string) =>
    prepareContactImport(csv).rows[0]?.issues.find((issue) => issue.code === code);

  it.each([
    ["waiver_signed_at", "waiver_date_invalid", "waiver_accepted,waiver_signed_at", "yes,"],
    ["date_of_birth", "dob_invalid", "date_of_birth", ""],
    ["visit_date", "visit_date_unreadable", "visit_date", ""],
    // This one needs the row to name financial evidence at all, or the date is
    // never read.
    ["payment_date", "payment_history_date_unreadable", "payment_amount,payment_date", "120.00,"],
  ])("bounds the %s warning", (_column, code, columns, lead) => {
    const csv = [
      `full_name,email,${columns}`,
      `Long Cell Lena,lena.import@example.com,${lead}"${longCell}"`,
    ].join("\n");

    const value = issueFor(csv, code)?.params?.value;
    expect(value).toBeDefined();
    expect(longCell.length).toBeGreaterThan(100);
    expect(text(value).length).toBeLessThanOrEqual(61);
    expect(value).toMatch(/…$/);
  });

  /**
   * The half of the bound's argument that a number alone cannot hold: it has to
   * stay above the size cap, or a declined size gets cut and the staffer is
   * shown a value that looks like it could have been one. Pinned here rather
   * than by re-deriving the constant, so raising `RENTAL_FIT_TEXT_LIMITS.size`
   * past the bound goes red instead of quietly truncating.
   */
  it("shows a declined size whole, however the bound is spelled", () => {
    const oneOver = "x".repeat(RENTAL_FIT_TEXT_LIMITS.size + 1);
    const csv = ["full_name,email,bcd_size", `Just Over Jo,jo.import@example.com,${oneOver}`].join(
      "\n",
    );

    const value = issueFor(csv, "size_too_long")?.params?.value;
    expect(value).toBe(oneOver);
    expect(value).not.toMatch(/…$/);
  });
});
