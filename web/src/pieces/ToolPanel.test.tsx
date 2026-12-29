import { render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";

import { ToolPanel } from "./ToolPanel";

const nothing = () => {};

test("What is in it is as wide as the panel, so that a scrollbar can't move it", () => {
  render(
    <ToolPanel title="New joint" scrolls onOk={nothing} onCancel={nothing}>
      <p>Pick a place</p>
    </ToolPanel>,
  );

  const { width } = screen.getByRole("form", { name: "New joint" }).style;
  expect(width).toBe("252px");
  expect(screen.getByText("Pick a place").parentElement!.style.width).toBe(width);
});
