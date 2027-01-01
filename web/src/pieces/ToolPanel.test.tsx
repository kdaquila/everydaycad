import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { ToolPanel } from "./ToolPanel";

const nothing = () => {};
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("What is in it is as wide as the panel, so that a scrollbar can't move it", () => {
  render(
    <ToolPanel title="New joint" scrolls onClose={nothing}>
      <p>Pick a place</p>
    </ToolPanel>,
  );

  const { width } = screen.getByRole("form", { name: "New joint" }).style;
  expect(width).toBe("252px");
  expect(screen.getByText("Pick a place").parentElement!.style.width).toBe(width);
});

/** Opens a panel in a window this wide, with the view between these two. */
function openIn(width: number, left: number, right: number, isSecond = false) {
  vi.stubGlobal("innerWidth", width);
  // It is there before any panel opens.
  const view = document.body.appendChild(document.createElement("main"));
  view.getBoundingClientRect = () => new DOMRect(left, 36, right - left, 480);
  render(
    <ToolPanel title="Sketch 1" isSecond={isSecond} onClose={nothing}>
      <p>Nothing drawn yet</p>
    </ToolPanel>,
  );
  const panel = screen.getByRole("form", { name: "Sketch 1" });
  // jsdom keeps the whole clamp(), and the place is the one in the middle of it.
  const at = (side: "left" | "top") => Number(/, (.+?)px,/.exec(panel.style[side])![1]);
  return { panel, at };
}

test("with room for it, a panel opens beside the view cube", () => {
  const { at } = openIn(1366, 180, 1112);
  expect([at("left"), at("top")]).toEqual([726, 170]);
});

test("in a small window it opens under the cube, clear of the origin in the middle", () => {
  const { panel, at } = openIn(1024, 180, 770);
  expect([at("left"), at("top")]).toEqual([508, 226]);

  // Double-clicking the title puts it back there.
  fireEvent.doubleClick(panel.querySelector("header")!);
  expect([at("left"), at("top")]).toEqual([508, 226]);
});

test.each([
  [768, 426],
  [600, 388],
  [560, 370],
])("in a window %i high, a second panel starts at %i, so that it fits", (height, top) => {
  vi.stubGlobal("innerHeight", height);
  const { at } = openIn(1024, 180, 770, true);
  expect([at("left"), at("top")]).toEqual([508, top]);
});

test("in a view that is too narrow for the panel, it still leaves the middle free", () => {
  const { at } = openIn(1024, 300, 700);
  expect(at("left")).toBe(524);
});
