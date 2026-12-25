// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraftRows } from "./use-draft-rows";

afterEach(cleanup);

const STORED = ["Pool day"];
const isRow = (value: unknown): value is string => typeof value === "string";
const toJson = (rows: readonly string[]) => JSON.stringify(rows);

function Editor({ draft }: { draft: string | null }) {
  const [rows, setRows] = useState(STORED);
  const hidden = useDraftRows({
    storageKey: "course-1",
    stored: STORED,
    readDraft: () => draft,
    isRow,
    toJson,
    onRestore: setRows,
  });
  return <input ref={hidden} type="hidden" name="rows" value={toJson(rows)} />;
}

function restored(draft: string | null) {
  const heard = vi.fn();
  document.addEventListener("input", heard);
  const { container } = render(<Editor draft={draft} />);
  document.removeEventListener("input", heard);
  return {
    posted: container.querySelector("input")?.value,
    announced: heard.mock.calls.length,
  };
}

describe("useDraftRows", () => {
  it("puts the draft's rows back and says so", () => {
    expect(restored('["Pool day","Reef day"]')).toEqual({
      posted: '["Pool day","Reef day"]',
      announced: 1,
    });
  });

  it.each([
    ["no draft", null],
    ["a draft that matches what is stored", '["Pool day"]'],
    ["a draft that is not JSON", "{ not json"],
    ["a draft with a row of another shape", '["Pool day",7]'],
    ["a draft that is not a list", '"Pool day"'],
  ])("leaves the stored rows alone for %s", (_case, draft) => {
    expect(restored(draft)).toEqual({ posted: '["Pool day"]', announced: 0 });
  });
});
