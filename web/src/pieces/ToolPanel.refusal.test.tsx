import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { NumberField } from "./fields";
import { ToolPanel } from "./ToolPanel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TOO_BIG = "That is too big.";

function panel(whyNotOk: string | undefined, onOk = () => {}, problem?: string) {
  return (
    <ToolPanel title="Fillet" whyNotOk={whyNotOk} onOk={onOk} onCancel={() => {}}>
      <NumberField label="Radius" value="25" onChange={() => {}} problem={problem} />
    </ToolPanel>
  );
}
/** Not the hidden help of the OK button. */
const said = (text: string) => screen.queryAllByText(text, { selector: "p" });
const enter = () => fireEvent.submit(screen.getByRole("form", { name: "Fillet" }));

test("Enter says in the panel why it can't be done, until that changes", () => {
  const onOk = vi.fn<() => void>();
  const { rerender } = render(panel("Click an edge first.", onOk));
  expect(said("Click an edge first.")).toHaveLength(0);
  enter();
  expect(said("Click an edge first.")).toHaveLength(1);
  expect(onOk).not.toHaveBeenCalled();

  rerender(panel(undefined, onOk));
  expect(said("Click an edge first.")).toHaveLength(0);
  rerender(panel("Click an edge first.", onOk));
  expect(said("Click an edge first.")).toHaveLength(0);
  rerender(panel(undefined, onOk));
  enter();
  expect(onOk).toHaveBeenCalledOnce();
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
