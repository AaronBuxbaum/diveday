import { describe, expect, it } from "vitest";
import { readCappedText } from "./capped-text";

const body = (text: string) =>
  new Request("http://localhost/", { method: "POST", body: text }).body;

describe("readCappedText", () => {
  it("returns a body at the cap, byte for byte", async () => {
    await expect(readCappedText(body("ééé"), 6)).resolves.toBe("ééé");
  });

  it("counts bytes, not characters, and answers null past the cap", async () => {
    await expect(readCappedText(body("ééé"), 5)).resolves.toBeNull();
  });

  it("stops reading a stream as soon as it passes the cap", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(10));
      },
    });
    await expect(readCappedText(endless, 25)).resolves.toBeNull();
    expect(pulled).toBeLessThan(6);
  });

  it("answers null when the stream breaks, and an empty string when there is none", async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("hung up"));
      },
    });
    await expect(readCappedText(broken, 25)).resolves.toBeNull();
    await expect(readCappedText(null, 25)).resolves.toBe("");
  });
});
