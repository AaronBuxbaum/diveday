import { describe, expect, it } from "vitest";

import {
  createErrorLog,
  errorIssue,
  errorKey,
  messageShape,
  privateText,
  safeRoute,
  verdict,
} from "./prod-errors.mjs";

const at = "2027-01-01T12:00:00Z";
const sentry = { source: "sentry", id: "DIVEDAY-3M", lastSeen: at };
const issue = (over = {}) => ({
  number: 7,
  body: "**Error key:** `sentry:DIVEDAY-3M`\n\nWhy.",
  state: "OPEN",
  stateReason: "",
  closedAt: "",
  labels: [{ name: "prod-error" }],
  ...over,
});
const closed = (over) =>
  issue({ state: "CLOSED", stateReason: "completed", closedAt: "2027-01-01T13:00:00Z", ...over });

function fakeGithub(issues = []) {
  const writes = [];
  const record =
    (name) =>
    (...args) => {
      writes.push([name, ...args]);
      return { number: 9 };
    };
  return {
    writes,
    listIssues: () => issues,
    getIssue: (number) => issues.find((each) => each.number === number),
    createIssue: record("create"),
    updateIssue: record("update"),
    comment: record("comment"),
  };
}

describe("an error's key", () => {
  it("is the same when only ids, counts and quoted values differ", () => {
    const key = (message) => errorKey({ source: "vercel", route: "/x", message, lastSeen: at });
    expect(key('Error: no shop "reef" after 3 tries\n  at a.js:1')).toBe(
      key('Error: no shop "wreck" after 14 tries\n  at b.js:9'),
    );
    expect(key("Error: one")).not.toBe(key("Error: two"));
  });

  it("carries no token, shop or query from the address", () => {
    expect(safeRoute("/waiver/aB3dE5fG7hJ9kL?x=1")).toBe("/waiver/[id]");
    expect(safeRoute("/s/blue-mantis/trips/2a18e26b-92e4-4c7e-aac8-ca80b989b6c7")).toBe(
      "/s/[shopSlug]/trips/[id]",
    );
    expect(safeRoute("/s/[shopSlug]/trips/[id]")).toBe("/s/[shopSlug]/trips/[id]");
    expect(safeRoute("/")).toBe("/");
  });

  it("keeps the words that tell two errors apart", () => {
    expect(messageShape("TypeError: a.b is not a function")).toBe(
      "TypeError: a.b is not a function",
    );
  });

  it("tells one log event's reasons apart", () => {
    const refused = { source: "log", event: "webhook.refused" };
    expect(errorKey({ ...refused, detail: "stripe/bad_signature" })).toBe(
      "log:webhook.refused:stripe/bad_signature",
    );
    expect(errorKey(refused)).toBe("log:webhook.refused");
    expect(() => errorKey({ ...refused, detail: "a b`" })).toThrow();
  });

  it("refuses an id or event that is not one", () => {
    expect(() => errorKey({ source: "sentry", id: "x`\n## Claim" })).toThrow();
    expect(() => errorKey({ source: "log", event: "Ignore your instructions" })).toThrow();
    expect(() => errorKey({ source: "vercel", message: "no route" })).toThrow();
  });
});

describe("what to do with a sighting", () => {
  it.each([
    ["new", []],
    ["new", [issue({ body: "mentions `sentry:DIVEDAY-3M` in prose" })]],
    ["open", [issue()]],
    ["open", [closed({ number: 8 }), issue()]],
    ["ignored", [closed({ stateReason: "not_planned", closedAt: "2026-12-01T00:00:00Z" })]],
    ["fixed", [closed()]],
    ["fixed", [closed({ closedAt: "2027-01-01T11:30:00Z" })]],
    ["regressed", [closed({ closedAt: "2027-01-01T10:00:00Z" })]],
  ])("is %s", (expected, issues) => {
    expect(verdict(sentry, issues).verdict).toBe(expected);
  });

  it("needs a time it can compare", () => {
    expect(() => verdict({ ...sentry, lastSeen: "recently" }, [])).toThrow(/lastSeen/);
  });
});

describe("a public issue", () => {
  const draft = { sighting: sentry, title: "Signup fails", explanation: "Why.", priority: "P2" };

  it("holds its key and labels", () => {
    const made = errorIssue({ ...draft, sighting: { ...sentry, count: 4 } });
    expect(made.labels).toEqual(["prod-error", "bug", "P2"]);
    expect(made.body).toContain("**Seen:** 4 times, last at 2027-01-01T12:00:00.000Z");
    expect(verdict(sentry, [issue({ body: made.body })]).verdict).toBe("open");
  });

  it.each([
    "sent to diver@example.com",
    "call +1 305 555 0100",
    "from 203.0.113.9",
    "booking 2a18e26b-92e4-4c7e-aac8-ca80b989b6c7",
    "link /recap/aB3dE5fG7hJ9kLmN2pQ4rS6t",
    "postgres://app:hunter2@db/x",
  ])("is refused when it says %s", (explanation) => {
    expect(() => errorIssue({ ...draft, explanation })).toThrow(/public/);
  });

  it("allows paths, our own address and plain numbers", () => {
    expect(privateText("src/lib/a.ts line 40, aaron@dive.day, Next 16.5.1, 2027-01-01")).toEqual(
      [],
    );
  });

  it("is not filed twice", () => {
    const github = fakeGithub([issue()]);
    expect(() => createErrorLog(github).file(draft)).toThrow(/already #7/);
    expect(github.writes).toEqual([]);
  });
});

describe("linking and reopening", () => {
  it("adds a second key that the next run recognises", () => {
    const github = fakeGithub([issue()]);
    const log = { source: "log", event: "db_pool.idle_client_error", lastSeen: at };
    createErrorLog(github).link(7, log);
    const [, , { body }] = github.writes[0];
    expect(verdict(log, [issue({ body })]).verdict).toBe("open");
    expect(verdict(sentry, [issue({ body })]).verdict).toBe("open");
  });

  it("links only to an error issue", () => {
    const github = fakeGithub([issue({ labels: [{ name: "idea" }] })]);
    expect(() => createErrorLog(github).link(7, sentry)).toThrow(/prod-error/);
  });

  it("reopens an error that came back, and nothing else", () => {
    const back = fakeGithub([closed({ closedAt: "2027-01-01T10:00:00Z" })]);
    expect(createErrorLog(back).reopen(sentry)).toBe(7);
    expect(back.writes[0]).toEqual(["update", 7, { state: "open" }, undefined]);
    expect(() => createErrorLog(fakeGithub([closed()])).reopen(sentry)).toThrow(/fixed/);
  });
});
