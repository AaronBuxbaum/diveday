import { describe, expect, it } from "vitest";
import { DECK_AT_HOME, deckScreens, nextOutstanding } from "./deck-screens";

const receipt = { id: "a", status: "boarded" };

describe("deckScreens", () => {
  it("starts at home with nobody open and nothing held", () => {
    expect(DECK_AT_HOME).toEqual({
      screen: "home",
      selected: null,
      exception: false,
      receipt: null,
      hold: 0,
      released: 0,
    });
  });

  it("closes the last person's sheet as the next person opens", () => {
    const open = deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: true });
    expect(deckScreens(open, { type: "next", id: "c" }).exception).toBe(false);
  });

  it("opens a person with their sheet closed, or open when asked, and keeps the last receipt, with the record held", () => {
    const before = { ...DECK_AT_HOME, exception: true, receipt };
    expect(deckScreens(before, { type: "open", id: "b", exception: false })).toEqual({
      screen: "person",
      selected: "b",
      exception: false,
      receipt,
      hold: 1,
      released: 0,
    });
    expect(deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: true }).exception).toBe(
      true,
    );
  });

  it("shows the receipt of what was saved over whoever was open, and drops it on a cleared mark", () => {
    const open = deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: true });
    const saved = deckScreens(open, { type: "saved", id: "a", receipt });
    expect(saved).toEqual({
      screen: "receipt",
      selected: "a",
      exception: false,
      receipt,
      hold: 1,
      released: 0,
    });
    expect(deckScreens(saved, { type: "saved", id: "a", receipt: null }).receipt).toBeNull();
  });

  it("holds the record anew for every person it brings on screen, until that hold is released", () => {
    const first = deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: false });
    const second = deckScreens(first, { type: "next", id: "c" });
    expect([first.hold, second.hold]).toEqual([1, 2]);
    expect(deckScreens(second, { type: "released", hold: 1 }).released).toBe(1);
    expect(deckScreens(second, { type: "released", hold: 2 })).toEqual({ ...second, released: 2 });
  });

  it("goes home with nobody left, keeping who was last open and their sheet", () => {
    const open = deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: true });
    expect(deckScreens(open, { type: "next", id: undefined })).toEqual({
      ...open,
      screen: "home",
      hold: 2,
    });
  });

  it("moves between screens and opens a sheet without touching the rest", () => {
    const open = deckScreens(DECK_AT_HOME, { type: "open", id: "b", exception: false });
    expect(deckScreens(open, { type: "show", screen: "find" })).toEqual({
      ...open,
      screen: "find",
    });
    expect(deckScreens(open, { type: "exception", shown: true })).toEqual({
      ...open,
      exception: true,
    });
  });
});

describe("nextOutstanding", () => {
  const people = [
    { id: "a", outstanding: true },
    { id: "b", outstanding: false },
    { id: "c", outstanding: true },
  ];

  it("looks forward first, then around the end, past those already recorded", () => {
    expect(nextOutstanding(people, "a")).toBe("c");
    expect(nextOutstanding(people, "c")).toBe("a");
    expect(nextOutstanding(people, null)).toBe("a");
  });

  it("never offers the person already open", () => {
    expect(nextOutstanding([{ id: "a", outstanding: true }], "a")).toBeUndefined();
  });
});
