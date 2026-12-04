import { describe, expect, it } from "vitest";
import { reservedMicroUsd } from "@/features/ai/assists/store";
import { buildStructuredRequest, callStructured } from "@/lib/ai/claude/structured";
import { fakeClaude, fakeClaudeMessage } from "@/test/fakes";
import { looksLikePdf, pdfInputTokens, waiverDraftBody, waiverDraftCall } from "./waiver-draft";

const kept = (text: string) => ({ text, leftOut: "no" as const });
const PARAGRAPHS = [
  kept("Release of Liability"),
  kept("I understand that scuba diving carries risks.\r\n"),
  { text: "Participant signature: ____________ Date: ______", leftOut: "signature" as const },
  { text: "Do you have asthma? Yes / No", leftOut: "medical" as const },
  kept("I agree."),
];
const draft = (overrides: Record<string, unknown> = {}) => ({
  paragraphs: PARAGRAPHS,
  notAWaiver: false,
  confidence: 1,
  ...overrides,
});

describe("waiverDraftBody long clauses", () => {
  it("keeps a long clause the model tagged as a signature line", () => {
    const clause = `I assume all risk of injury. ${"I release the shop from every claim. ".repeat(10)}Initial here: ____`;
    const result = waiverDraftBody(
      draft({ paragraphs: [...PARAGRAPHS, { text: clause, leftOut: "signature" as const }] }),
    );
    expect(result?.body).toContain("I assume all risk of injury.");
    expect(result?.leftOut.map((item) => item.reason)).toEqual(["signature", "medical"]);
  });
});

describe("waiverDraftBody edges", () => {
  const sig = (length: number) => ({ text: "x".repeat(length), leftOut: "signature" as const });
  const withParagraph = (paragraph: { text: string; leftOut: "signature" | "medical" }) =>
    waiverDraftBody(draft({ paragraphs: [...PARAGRAPHS, paragraph] }));

  it("leaves out a signature line of exactly 250 characters and keeps one of 251", () => {
    expect(withParagraph(sig(250))?.body).not.toContain("x".repeat(250));
    expect(withParagraph(sig(251))?.body).toContain("x".repeat(251));
  });

  it("cuts the excerpt of a skipped paragraph after 120 characters, not before", () => {
    const at = (length: number) =>
      withParagraph({ text: "y".repeat(length), leftOut: "medical" })?.leftOut.at(-1)?.excerpt;
    expect(at(120)).toBe("y".repeat(120));
    expect(at(121)).toBe(`${"y".repeat(120)}…`);
  });

  it("skips a blank paragraph without listing it as left out", () => {
    const result = withParagraph({ text: "  \n ", leftOut: "signature" });
    expect(result?.leftOut.map((item) => item.reason)).toEqual(["signature", "medical"]);
  });
});

describe("waiverDraftCall", () => {
  it("leaves room for a long release, and asks for the PDF's own paragraphs", () => {
    const call = waiverDraftCall("JVBERi0xLjQ=");
    expect(call.maxTokens).toBe(16_000);
    expect(call.system).toMatch(/word for word/);
  });

  it("sends the PDF as a document block on the draft model", () => {
    const request = buildStructuredRequest(waiverDraftCall("JVBERi0xLjQ="));
    expect(request.model).toBe("claude-sonnet-5-5");
    expect(request.messages[0]?.content).toEqual([
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQ=" },
      },
      { type: "text", text: "Lay out this release as plain text." },
    ]);
  });

  it("drops an answer read with low confidence", async () => {
    const provider = fakeClaude({
      reply: () =>
        fakeClaudeMessage({
          text: JSON.stringify(draft({ confidence: 0.3 })),
        }),
    });
    expect((await callStructured(provider, waiverDraftCall("x"))).value).toBeNull();
  });
});

describe("the reservation for a PDF", () => {
  it("grows with the file, so a long release is held against the cap before it is sent", () => {
    const small = Buffer.from("%PDF-1.7 short").toString("base64");
    const large = Buffer.alloc(5 * 1024 * 1024, 65).toString("base64");
    expect(pdfInputTokens(small)).toBe(20_000);
    expect(pdfInputTokens(large)).toBe(300_000);
    // Sonnet input is 2 micro-USD a token: the 280K tokens between them, held before sending.
    expect(
      reservedMicroUsd(waiverDraftCall(large)) - reservedMicroUsd(waiverDraftCall(small)),
    ).toBe((300_000 - 20_000) * 2);
    // The hint is the cap's, never part of the request.
    expect(JSON.stringify(buildStructuredRequest(waiverDraftCall(small)))).not.toContain(
      "inputTokens",
    );
  });
});

describe("waiverDraftBody", () => {
  it("builds the draft from the PDF's own paragraphs, word for word", () => {
    expect(waiverDraftBody(draft())?.body).toBe(
      "Release of Liability\n\nI understand that scuba diving carries risks.\n\nI agree.",
    );
  });

  it("names every paragraph it left out, and why, so the owner can check each one", () => {
    expect(waiverDraftBody(draft())?.leftOut).toEqual([
      { reason: "signature", excerpt: "Participant signature: ____________ Date: ______" },
      { reason: "medical", excerpt: "Do you have asthma? Yes / No" },
    ]);
  });

  it("cuts a long paragraph it left out to its opening words", () => {
    const long = `Medical history. ${"Please answer every question below honestly. ".repeat(6)}`;
    const leftOut = waiverDraftBody(
      draft({ paragraphs: [...PARAGRAPHS, { text: long, leftOut: "medical" }] }),
    )?.leftOut;
    expect(leftOut?.at(-1)?.excerpt).toMatch(/^Medical history\. Please answer .*…$/);
    expect(leftOut?.at(-1)?.excerpt.length).toBeLessThanOrEqual(121);
  });

  it("is null for a document that is not a waiver, or a length the editor refuses", () => {
    expect(waiverDraftBody(draft({ notAWaiver: true }))).toBeNull();
    expect(waiverDraftBody(draft({ paragraphs: [kept("Too short.")] }))).toBeNull();
    expect(waiverDraftBody(draft({ paragraphs: [kept("x".repeat(12_001))] }))).toBeNull();
  });
});

describe("looksLikePdf", () => {
  it("reads the header, not the name", () => {
    expect(looksLikePdf(new TextEncoder().encode("%PDF-1.7\n..."))).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode("<html>"))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
  });
});
