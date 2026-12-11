import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/new-form.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "formEncType");

describe("formEncType", () => {
  it.each([
    [
      "a quoted encType",
      'export const F = () => <form action={save} encType="multipart/form-data" />;',
    ],
    ["an encType in braces", "export const F = () => <form encType={kind} action={save} />;"],
    [
      "an encType after an arrow, which the old text scan's [^>]* stopped short of",
      'export const F = () => <form action={() => save()} encType="multipart/form-data" />;',
    ],
    [
      "a button's formEncType",
      'export const F = () => <button formAction={save} formEncType="text/plain" />;',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("names the function action in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export const F = () => <form encType="multipart/form-data" />;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "formEncType");
    expect(refusal?.message).toMatch(/function action/);
  });

  it.each([
    ["a form with no encType", 'export const F = () => <form action={save} method="post" />;'],
    ["the words in text", "export const F = () => <p>encType=multipart</p>;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a test alone", () => {
    const file = "src/app/shop/new-form.test.tsx";
    expect(lint('export const F = () => <form encType="x" />;', file)).toEqual([]);
  });
});
