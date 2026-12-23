import { describe, expect, it } from "vitest";
import {
  finishedMapping,
  type LogbookFiles,
  type LogbookFilesEvent,
  logbookFilesReducer,
  MAX_MAPPED_BYTES,
  NO_FILES,
} from "./computer-csv-mapping";

const first = new File(["Date,Depth"], "first.csv");
const second = new File(["Other"], "second.csv");

function following(...events: LogbookFilesEvent[]): LogbookFiles {
  return events.reduce(logbookFilesReducer, NO_FILES);
}

const mapped: LogbookFilesEvent[] = [
  { type: "chosen", files: [first] },
  { type: "mappingToggled", on: true },
  { type: "headersRead", file: first, headers: ["Date", "Depth"] },
  { type: "columnMapped", field: "date", header: "Date" },
  { type: "unitsChosen", units: { dateFormat: "iso" } },
];

function finished(...events: LogbookFilesEvent[]) {
  const { mapping } = following(...mapped, ...events);
  return mapping && finishedMapping(mapping);
}

describe("logbookFilesReducer", () => {
  it("reads headers for a file only when mapping is on", () => {
    expect(following({ type: "chosen", files: [first] }).mapping).toBeNull();
    expect(following({ type: "mappingToggled", on: true }).mapping?.read).toEqual({
      at: "no_file",
    });
    expect(following(...mapped.slice(0, 2)).mapping?.read).toEqual({ at: "reading", file: first });
  });

  it("prefers the CSV among several files", () => {
    const fit = new File([""], "dive.fit");
    const state = following(
      { type: "mappingToggled", on: true },
      { type: "chosen", files: [fit, first] },
    );
    expect(state.mapping?.read).toEqual({ at: "reading", file: first });
  });

  it("refuses a file too large to read here", () => {
    const large = new File([new Uint8Array(MAX_MAPPED_BYTES + 1)], "large.csv");
    const state = following(
      { type: "chosen", files: [large] },
      { type: "mappingToggled", on: true },
    );
    expect(state.mapping?.read).toEqual({ at: "refused" });
  });

  it("starts the mapping over for other files and ignores the first file's late answer", () => {
    const state = following(
      ...mapped.slice(0, 2),
      { type: "chosen", files: [second] },
      { type: "headersRead", file: first, headers: ["Date"] },
      { type: "headersRefused", file: first },
    );
    expect(state.mapping?.read).toEqual({ at: "reading", file: second });
    expect(following(...mapped, { type: "chosen", files: [second] }).mapping).toMatchObject({
      columns: {},
      dateFormat: "",
    });
  });

  it("clears to no files and no mapping", () => {
    expect(following(...mapped, { type: "cleared" })).toEqual(NO_FILES);
  });
});

describe("finishedMapping", () => {
  it("fills in the units nothing needs", () => {
    expect(finished()).toEqual({
      columns: { date: "Date" },
      dateFormat: "iso",
      durationUnit: "seconds",
      depthUnit: "m",
    });
  });

  it("waits for a date, its format and the units of the columns that carry one", () => {
    expect(finished({ type: "columnMapped", field: "date", header: "" })).toBeNull();
    expect(finished({ type: "unitsChosen", units: { dateFormat: "" } })).toBeNull();
    const depth: LogbookFilesEvent = { type: "columnMapped", field: "maxDepth", header: "Depth" };
    expect(finished(depth)).toBeNull();
    expect(finished(depth, { type: "unitsChosen", units: { depthUnit: "ft" } })).toMatchObject({
      columns: { date: "Date", maxDepth: "Depth" },
      depthUnit: "ft",
    });
  });

  it("refuses one column mapped twice, and a column the file does not have", () => {
    expect(finished({ type: "columnMapped", field: "device", header: "Date" })).toBeNull();
    expect(finished({ type: "columnMapped", field: "device", header: "Serial" })).toBeNull();
  });
});
