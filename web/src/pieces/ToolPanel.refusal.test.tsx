import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { NumberField } from "./fields";
import { ToolPanel } from "./ToolPanel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TOO_BIG = "That is too big.";

function panel(whyNot: string | undefined, run = () => {}, problem?: string) {
  return (
    <ToolPanel title="Export" action={{ name: "Export", run, whyNot }} onClose={() => {}}>
      <NumberField label="Radius" value="25" onChange={() => {}} problem={problem} />
    </ToolPanel>
  );
}
/** Not the hidden help of the button. */
const said = (text: string) => screen.queryAllByText(text, { selector: "p" });
const enter = () => fireEvent.submit(screen.getByRole("form", { name: "Export" }));

test("Enter says in the panel why it can't be done, until that changes", () => {
  const run = vi.fn<() => void>();
  const { rerender } = render(panel("Pick a part first.", run));
  expect(said("Pick a part first.")).toHaveLength(0);
  enter();
  expect(said("Pick a part first.")).toHaveLength(1);
  expect(run).not.toHaveBeenCalled();

  rerender(panel(undefined, run));
  expect(said("Pick a part first.")).toHaveLength(0);
  rerender(panel("Pick a part first.", run));
  expect(said("Pick a part first.")).toHaveLength(0);
  rerender(panel(undefined, run));
  enter();
  expect(run).toHaveBeenCalledOnce();
});

test("a problem under its field is only said again if it is out of sight", () => {
  render(panel(TOO_BIG, undefined, TOO_BIG));
  const place = vi.spyOn(said(TOO_BIG)[0]!, "getBoundingClientRect");
  enter();
  expect(said(TOO_BIG)).toHaveLength(1);

  place.mockReturnValue(new DOMRect(0, window.innerHeight, 100, 20));
  enter();
  expect(said(TOO_BIG)).toHaveLength(2);
});
