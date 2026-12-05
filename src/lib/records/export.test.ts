import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  buildCsv,
  buildDiverExportBundle,
  buildExportBundle,
  csvCell,
  exportFileName,
  exportPhotoPath,
  fetchExportPhotos,
  zipExportBundle,
} from "./export";

describe("csv serialization", () => {
  it("escapes commas, quotes, and line breaks per RFC 4180", () => {
    expect(csvCell('Reef "Shark" Point')).toBe('"Reef ""Shark"" Point"');
    expect(csvCell("O'Malley, Sean")).toBe('"O\'Malley, Sean"');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("plain")).toBe("plain");
  });

  it("neutralizes cells that would open as spreadsheet formulas", () => {
    // Diver-controlled text (a public booking's name) must never execute when
    // the owner opens the export in Excel/LibreOffice.
    expect(csvCell("=1+2")).toBe("'=1+2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-Dana")).toBe("'-Dana");
    // A DDE-style payload needs letters/pipes after the sign — still guarded.
    expect(csvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    // Composes with RFC-4180 quoting when the payload also carries a comma.
    expect(csvCell("=SUM(A1,A2)")).toBe('"\'=SUM(A1,A2)"');
    // Numbers are not diver-authored text and keep their sign.
    expect(csvCell(-500)).toBe("-500");
  });

  /**
   * The OWASP CSV-injection bypass set, decided one by one. A spreadsheet's
   * import can trim leading blanks, and an East Asian locale can read a
   * full-width sign as its ASCII twin, so each of those still opens as a
   * formula somewhere and is neutralized. The apostrophe costs a name nothing.
   */
  it("neutralizes a formula behind leading blanks or line breaks", () => {
    expect(csvCell(" =1+2")).toBe("' =1+2");
    expect(csvCell("   @SUM(A1)")).toBe("'   @SUM(A1)");
    expect(csvCell("\n=1+2")).toBe('"\'\n=1+2"');
    expect(csvCell("\r\n=1+2")).toBe('"\'\r\n=1+2"');
    expect(csvCell("\u00a0-cmd|' /C calc'!A0")).toBe("'\u00a0-cmd|' /C calc'!A0");
    // A phone number behind a stray space is still a phone number.
    expect(csvCell(" +1 305 555 0100")).toBe(" +1 305 555 0100");
  });

  it("neutralizes the full-width signs an East Asian locale reads as formulas", () => {
    expect(csvCell("\uff1d1+2")).toBe("'\uff1d1+2");
    expect(csvCell("\uff20cmd")).toBe("'\uff20cmd");
    expect(csvCell("\uff0bcmd|' /C calc'!A0")).toBe("'\uff0bcmd|' /C calc'!A0");
    expect(csvCell("\uff0dDana")).toBe("'\uff0dDana");
  });

  /**
   * A line break **inside** a cell, followed by `=`: decided, not neutralized.
   * The cell does not start a formula, and RFC-4180 quoting keeps the break
   * inside the one cell, so every spreadsheet that reads the quotes sees text
   * that begins "Reef". An apostrophe could not help a reader that ignores
   * the quotes anyway: it would land on the first line, not the second.
   */
  it("keeps a mid-cell line break and its formula-looking second line as quoted text", () => {
    expect(csvCell("Reef\r\n=1+2")).toBe('"Reef\r\n=1+2"');
    expect(csvCell("Reef\n@cmd")).toBe('"Reef\n@cmd"');
  });

  it("passes phone-shaped strings through intact for import wizards", () => {
    // An E.164 number must reach a destination system unaltered — a purely
    // numeric cell can display as a number in a spreadsheet but never reach
    // a command payload, so fidelity wins here.
    expect(csvCell("+1 305 555 0100")).toBe("+1 305 555 0100");
    expect(csvCell("+44 (0) 20 7946 0958")).toBe("+44 (0) 20 7946 0958");
    expect(csvCell("-305.555.0100")).toBe("-305.555.0100");
  });

  it("serializes empties, dates, booleans, and numbers unambiguously", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(new Date("2026-07-22T14:30:00Z"))).toBe("2026-07-22T14:30:00.000Z");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(0)).toBe("0");
  });

  it("builds a header-first CRLF document and rejects ragged rows", () => {
    const csv = buildCsv(["id", "name"], [["1", "Ada"]]);
    expect(csv).toBe("id,name\r\n1,Ada\r\n");
    expect(() => buildCsv(["id", "name"], [["only-one-cell"]])).toThrow(/cells/);
  });

  it("keeps an empty table as a header-only file, not a missing one", () => {
    expect(buildCsv(["id"], [])).toBe("id\r\n");
  });
});

describe("export bundle", () => {
  const input = {
    shopName: "Blue Mantis Dive Co.",
    shopSlug: "blue-mantis",
    timezone: "America/New_York",
    tables: [
      {
        file: "people.csv",
        header: ["id", "full_name"],
        rows: [
          ["p1", "Priya Sharma"],
          ["p2", "Sean O'Malley, Jr."],
        ],
        note: "Every person the shop knows.",
      },
      { file: "trips.csv", header: ["id"], rows: [], note: "Scheduled trips." },
    ],
    photoUrls: [],
    medicalAnswerPersonIds: [],
  };
  const now = new Date("2026-07-22T14:30:00Z");

  it("names the zip for the shop and the shop-local date", () => {
    // 14:30Z is still 2026-07-22 in New York; a late-UTC instant would not be.
    expect(exportFileName("blue-mantis", now, "America/New_York")).toBe(
      "diveday-export-blue-mantis-2026-07-22.zip",
    );
    expect(
      exportFileName("blue-mantis", new Date("2026-07-23T02:30:00Z"), "America/New_York"),
    ).toBe("diveday-export-blue-mantis-2026-07-22.zip");
  });

  it("leads with a README manifest carrying counts, notes, and honest gaps", () => {
    const files = buildExportBundle(input, now);
    expect(files.map((file) => file.name)).toEqual(["README.txt", "people.csv", "trips.csv"]);
    const readme = files[0].content;
    expect(readme).toContain("Blue Mantis Dive Co. (blue-mantis)");
    expect(readme).toContain("Exported at: 2026-07-22T14:30:00.000Z");
    expect(readme).toContain("people.csv (2 rows): Every person the shop knows.");
    expect(readme).toContain("trips.csv (0 rows)");
    expect(readme).toContain("Not included in this bundle:");
  });

  /**
   * Each family the person-column registry withholds from a diver's own
   * bundle (`exportWhy` in src/db/people/person-columns.ts) that a diver could ask
   * for gets a README line, so "everything" is not claimed over a gap.
   */
  it("names in the diver README each record family it leaves out", () => {
    const [readme] = buildDiverExportBundle(
      {
        shopName: "Blue Mantis Dive Co.",
        shopSlug: "blue-mantis",
        timezone: "America/New_York",
        diverName: "Priya Sharma",
        tables: [],
        photoUrls: [],
      },
      now,
    );
    const notIncluded = String(readme?.content).split("Not included in this bundle:")[1] ?? "";
    for (const family of ["rebooking offers", "staff notes", "activity trail"]) {
      expect(notIncluded.toLowerCase()).toContain(family);
    }
    // Medical answers, messages and found items ride in the diver's bundle
    // (Aaron, 2026-11-05), so the README must not say they were left out.
    for (const shipped of ["medical", "messages", "lost-and-found"]) {
      expect(notIncluded.toLowerCase()).not.toContain(shipped);
    }
    // A diver's own recap pulses ride in their bundle since #3862, so the
    // README must not tell them they were left out.
    expect(notIncluded.toLowerCase()).not.toContain("recap pulses");
  });

  it("round-trips through the zip byte-for-byte", () => {
    const files = buildExportBundle(input, now);
    const unzipped = unzipSync(zipExportBundle(files));
    expect(Object.keys(unzipped).sort()).toEqual(["README.txt", "people.csv", "trips.csv"]);
    expect(strFromU8(unzipped["people.csv"])).toBe(
      'id,full_name\r\np1,Priya Sharma\r\np2,"Sean O\'Malley, Jr."\r\n',
    );
  });

  it("zips a Uint8Array photo file alongside the CSVs unmodified", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const files = [
      ...buildExportBundle(input, now),
      { name: "photos/cards/x.jpg", content: bytes },
    ];
    const unzipped = unzipSync(zipExportBundle(files));
    expect(unzipped["photos/cards/x.jpg"]).toEqual(bytes);
  });
});

describe("exportPhotoPath", () => {
  it("mirrors a managed blob URL's pathname under photos/", () => {
    expect(
      exportPhotoPath("https://diveday-media.s3.us-east-1.amazonaws.com/recap/ab12-photo.jpg"),
    ).toBe("photos/recap/ab12-photo.jpg");
  });
});

describe("fetchExportPhotos", () => {
  const env = { MEDIA_BUCKET_NAME: "diveday-media", MEDIA_AWS_REGION: "us-east-1" };
  const managed = "https://diveday-media.s3.us-east-1.amazonaws.com/cards/a.jpg";

  it("fetches only our own media URLs, dedupes, and never touches an external or root-relative link", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(new Uint8Array([9, 9]).buffer, { status: 200 }),
    );
    const photos = await fetchExportPhotos(
      [managed, managed, "https://evil.example.com/x.jpg", "/dive-sites/default.jpg"],
      fetchImpl as unknown as typeof fetch,
      env,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(managed, expect.anything());
    expect(photos.photos).toEqual([{ path: "photos/cards/a.jpg", bytes: new Uint8Array([9, 9]) }]);
  });

  /**
   * This filter is the SSRF guard on a server-side fetch. It used to accept
   * any `*.s3.*.amazonaws.com` or `*.cloudfront.net` host, so a pasted URL
   * could point it at an attacker's bucket.
   */
  it("does not fetch another account's bucket or an arbitrary CloudFront host", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const photos = await fetchExportPhotos(
      [
        "https://attacker.s3.us-east-1.amazonaws.com/cards/a.jpg",
        "https://d1234.cloudfront.net/cards/a.jpg",
      ],
      fetchImpl as unknown as typeof fetch,
      env,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(photos.photos).toEqual([]);
  });

  it("keeps a missing photo out of bytes but records its failure", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    const photos = await fetchExportPhotos([managed], fetchImpl as unknown as typeof fetch, env);
    expect(photos.photos).toEqual([]);
  });

  it("records a thrown photo fetch without failing the whole export", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    const photos = await fetchExportPhotos([managed], fetchImpl as unknown as typeof fetch, env);
    expect(photos.photos).toEqual([]);
  });
});

describe("export media completeness", () => {
  const env = { MEDIA_BUCKET_NAME: "diveday-media", MEDIA_AWS_REGION: "us-east-1" };
  const host = "https://diveday-media.s3.us-east-1.amazonaws.com";

  it("retains a coded failure alongside successful bytes without serializing URLs", async () => {
    const result = await fetchExportPhotos(
      [`${host}/waivers/missing.pdf?secret=private`, `${host}/cards/ok.jpg`],
      vi.fn(async (url) =>
        String(url).includes("missing")
          ? new Response(null, { status: 404 })
          : new Response(new Uint8Array([1, 2, 3])),
      ) as typeof fetch,
      env,
    );
    expect(result.manifest).toMatchObject({
      expected: 2,
      included: 1,
      complete: false,
      files: [
        {
          path: "photos/cards/ok.jpg",
          status: "included",
          bytes: 3,
          sha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
        },
        { path: "photos/waivers/missing.pdf", status: "missing", reason: "http_error" },
      ],
    });
    expect(JSON.stringify(result.manifest)).not.toContain("secret");
    expect(result.photos).toHaveLength(1);
  });

  it("records fetch and body errors without leaking exception details", async () => {
    const result = await fetchExportPhotos(
      [`${host}/waivers/a.pdf`],
      vi.fn(async () => {
        throw new Error("private-url-and-row");
      }) as typeof fetch,
      env,
    );
    expect(result.manifest).toMatchObject({ complete: false, files: [{ reason: "fetch_failed" }] });
    expect(JSON.stringify(result)).not.toContain("private-url-and-row");
  });
});

it("reads private import evidence through signed S3, never a public CDN request", async () => {
  const fetchImpl = vi.fn(async () => new Response(new Uint8Array([7, 8])));
  const result = await fetchExportPhotos(
    ["https://media.example.com/import-waivers/source.pdf"],
    fetchImpl as typeof fetch,
    {
      MEDIA_PUBLIC_URL_BASE: "https://media.example.com",
      MEDIA_BUCKET_NAME: "diveday-media",
      MEDIA_AWS_REGION: "us-east-1",
      MEDIA_AWS_ACCESS_KEY_ID: "test-access",
      MEDIA_AWS_SECRET_ACCESS_KEY: "test-secret",
    },
  );
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
  expect(String(url)).toBe(
    "https://diveday-media.s3.us-east-1.amazonaws.com/import-waivers/source.pdf",
  );
  expect(new Headers(init.headers).get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
  expect(result.manifest.complete).toBe(true);
});

it("exports a private diver photo through a signed S3 read", async () => {
  const fetchImpl = vi.fn(async () => new Response(new Uint8Array([7, 8])));
  const result = await fetchExportPhotos(
    ["https://media.example.com/private-person-photos/abcdefghijklmnopqrstuv.jpg"],
    fetchImpl as typeof fetch,
    {
      MEDIA_PUBLIC_URL_BASE: "https://media.example.com",
      MEDIA_BUCKET_NAME: "diveday-media",
      MEDIA_AWS_REGION: "us-east-1",
      MEDIA_AWS_ACCESS_KEY_ID: "test-access",
      MEDIA_AWS_SECRET_ACCESS_KEY: "test-secret",
    },
  );
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
  expect(String(url)).toBe(
    "https://diveday-media.s3.us-east-1.amazonaws.com/private-person-photos/abcdefghijklmnopqrstuv.jpg",
  );
  expect(new Headers(init.headers).get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
  expect(result.photos).toEqual([
    {
      path: "photos/private-person-photos/abcdefghijklmnopqrstuv.jpg",
      bytes: new Uint8Array([7, 8]),
    },
  ]);
  expect(JSON.stringify(result.manifest)).not.toContain("media.example.com");
});

it("does not fall back to an unsigned fetch for a private diver photo", async () => {
  const fetchImpl = vi.fn();
  const result = await fetchExportPhotos(
    ["https://media.example.com/private-person-photos/abcdefghijklmnopqrstuv.jpg"],
    fetchImpl,
    {
      MEDIA_PUBLIC_URL_BASE: "https://media.example.com",
      MEDIA_BUCKET_NAME: "diveday-media",
      MEDIA_AWS_REGION: "us-east-1",
    },
  );
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(result.manifest).toMatchObject({
    complete: false,
    files: [{ status: "missing", reason: "storage_unconfigured" }],
  });
});

it("does not fall back to public reads when private evidence credentials are absent", async () => {
  const fetchImpl = vi.fn();
  const result = await fetchExportPhotos(
    ["https://media.example.com/import-receipts/source.pdf"],
    fetchImpl,
    {
      MEDIA_PUBLIC_URL_BASE: "https://media.example.com",
      MEDIA_BUCKET_NAME: "diveday-media",
      MEDIA_AWS_REGION: "us-east-1",
    },
  );
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(result.manifest).toMatchObject({
    complete: false,
    files: [{ reason: "storage_unconfigured" }],
  });
});
