// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFormPutBack } from "./use-form-put-back";

afterEach(cleanup);

function Wrapped({
  source,
  putBack,
}: {
  source: string | null;
  putBack: (form: HTMLFormElement, source: string) => void;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  useFormPutBack(wrapper, source, putBack);
  return (
    <div ref={wrapper}>
      <form aria-label="Course" />
    </div>
  );
}

it("hands over the form inside it for each new source, and never for none", () => {
  const putBack = vi.fn();
  const { rerender, getByRole } = render(<Wrapped source={null} putBack={putBack} />);
  expect(putBack).not.toHaveBeenCalled();
  rerender(<Wrapped source="first" putBack={putBack} />);
  rerender(<Wrapped source="first" putBack={putBack} />);
  expect(putBack.mock.calls).toEqual([[getByRole("form"), "first"]]);
  rerender(<Wrapped source="second" putBack={putBack} />);
  expect(putBack).toHaveBeenCalledTimes(2);
});
