import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { useSketch } from "@/sketch/state";
import { startOnPlane } from "@/sketch/mode";
import { openForTest } from "@/state/openForTest";
import { defaultOf, keepTools, restoreTools, TOOLS } from "@/state/toolChoice";
import { noteSqueezed, startingWindow, useWindow } from "@/state/window";
import { ToolsPanel } from "@/window/ToolsPanel";

import { cancelCustomizing, useCustomizing } from "./state";

const user = userEvent.setup({ delay: null });

beforeEach(() => {
  localStorage.clear();
  restoreTools();
  cancelCustomizing(false);
  useSketch.setState(useSketch.getInitialState(), true);
  openForTest();
  useWindow.setState(startingWindow(1366));
  render(<ToolsPanel />);
});
afterEach(cleanup);

const button = (name: string) => screen.getByRole("button", { name });
const section = (name: string) => screen.getByRole("region", { name });
const namesIn = (element: HTMLElement) =>
  within(element)
    .getAllByRole("button")
    .map((each) => each.getAttribute("aria-label"));
const kept = () => JSON.parse(localStorage.getItem(TOOLS) ?? "{}");

async function customize(row: string) {
  await user.click(button(row));
  await user.click(await screen.findByRole("menuitem", { name: "Customize" }));
  return screen.findByRole("dialog", { name: row });
}

const TOOL = 36;
function at(element: Element, left: number, top: number, height: number) {
  element.getBoundingClientRect = () => new DOMRect(left, top, 170, height);
}
/** Puts the panel on the left and the flap-out to the right of it, as jsdom has no places. */
function placeAll() {
  at(document.querySelector("[data-tools-panel]")!.parentElement!, 0, 0, 700);
  at(screen.getByRole("dialog"), 174, 100, 500);
  for (const list of document.querySelectorAll("[data-customizing]")) {
    const left = list.getAttribute("data-customizing") === "column" ? 0 : 174;
    [...list.querySelectorAll("[data-tool]")].forEach((tool, index) =>
      at(tool, left, 100 + index * TOOL, TOOL),
    );
  }
}

const mouse = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  button: 0,
  buttons: 1,
  pointerId: 1,
  isPrimary: true,
});
function drag(name: string, x: number, y: number) {
  placeAll();
  fireEvent.pointerDown(button(name), mouse(20, 110));
  fireEvent.pointerMove(window, mouse(x, y));
  placeAll();
  fireEvent.pointerMove(window, mouse(x, y));
}
const letGo = () => fireEvent.pointerUp(window, mouse(0, 0));

test("dragging moves a tool to the other list and changes the order, and OK keeps it", async () => {
  const box = await customize("More in Sketch");
  drag("Circle", 40, 100 + TOOL * 1.5);
  letGo();
  expect(namesIn(section("Sketch"))).toEqual([
    "New sketch",
    "Circle",
    "Pen",
    "Rectangle",
    "More in Sketch",
  ]);
  drag("Pen", 300, 100 + TOOL * 0.5);
  letGo();
  expect(namesIn(box).slice(0, 2)).toEqual(["Pen", "Arc"]);
  expect(kept()).toEqual({});

  await user.click(button("OK"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(kept().sketch.column).toEqual(["sketch", "circle", "rectangle"]);
  expect(kept().sketch.flapOut.slice(0, 2)).toEqual(["pen", "arc"]);
});

test("dragging a tool out of Reference geometry makes it a section with a heading", async () => {
  await customize("Reference geometry");
  drag("Axis", 40, 300);
  letGo();
  await user.click(button("OK"));
  expect(screen.getByRole("heading", { name: "Reference geometry" })).toBeDefined();
  expect(namesIn(section("Reference geometry"))).toEqual(["Axis", "More in Reference geometry"]);
});

test("a press without moving does nothing, and Esc during a drag puts the tool back", async () => {
  await customize("More in Sketch");
  await user.click(button("Circle"));
  expect(useCustomizing.getState().held).toBeUndefined();

  drag("Circle", 40, 110);
  expect(useCustomizing.getState().lists.column).toContain("circle");
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.pointerMove(window, mouse(40, 150));
  letGo();
  const { lists, section: customized } = useCustomizing.getState();
  expect(lists.column).toEqual(defaultOf("sketch").column);
  expect(customized).toBe("sketch");
});

test("all of it works with the keyboard", async () => {
  act(() => button("Reference geometry").focus());
  await user.keyboard("{Enter}");
  const plane = await screen.findByRole("menuitem", { name: "Plane" });
  await waitFor(() => expect(document.activeElement).toBe(plane));
  await user.keyboard("{End}{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Plane")));

  // To the axis, and with that to the column.
  await user.keyboard("{ArrowDown} ");
  expect(button("Axis").getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(button("Axis"));
  expect(screen.getByRole("status").textContent).toBe("Axis: in the column, 1 of 1");
  await user.keyboard(" {ArrowRight}{ArrowDown} {ArrowUp}");
  expect(screen.getByRole("status").textContent).toBe("Point in space: in the flap-out, 1 of 3");

  // Esc first puts back what is held, also from the other list, and the focus goes along.
  await user.keyboard("{ArrowLeft}{Escape}");
  expect(document.activeElement).toBe(button("Point in space"));
  expect(useCustomizing.getState().lists.flapOut).toEqual(["plane", "placePoint", "ucs"]);
  await user.keyboard("{Tab}{Tab}{Enter}");
  expect(kept().reference).toEqual({ column: ["axis"], flapOut: ["plane", "placePoint", "ucs"] });
  const row = button("More in Reference geometry");
  await waitFor(() => expect(document.activeElement).toBe(row));
});

test("another tool that gets the focus puts down the one that the keyboard holds", async () => {
  await customize("Reference geometry");
  act(() => button("Plane").focus());
  await user.keyboard(" {ArrowDown}");
  await user.click(button("UCS"));
  await user.keyboard("{ArrowUp}");
  const { held, lists } = useCustomizing.getState();
  expect(held).toBeUndefined();
  expect(lists.flapOut).toEqual(["axis", "plane", "placePoint", "ucs"]);
  expect(document.activeElement).toBe(button("Point in space"));
});

test("Esc cancels from anywhere, and doesn't end the current tool", async () => {
  act(() => {
    runCommand(commandOf("sketch"));
    startOnPlane("XY");
    runCommand(commandOf("pen"));
  });
  await customize("More in Sketch");
  drag("Circle", 40, 110);
  letGo();
  await user.click(document.body); // A click elsewhere leaves it open.
  expect(screen.getByRole("dialog")).toBeDefined();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(kept()).toEqual({});
  expect(useSketch.getState().tool).toBe("pen");
});

test("tools don't run meanwhile, and only one section is customized at a time", async () => {
  await customize("More in Constraints");
  const why = "Finish customizing Constraints in the tools panel first.";
  act(() => runCommand(commandOf("sketch")));
  expect(useWindow.getState().notice).toBe(why);
  expect(button("Extrude").getAttribute("aria-disabled")).toBe("true");

  await user.click(button("More in Solid"));
  const item = await screen.findByRole("menuitem", { name: "Customize" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
});

test("Reset to default only counts after OK", async () => {
  await customize("Reference geometry");
  expect(button("Reset to default").getAttribute("aria-disabled")).toBe("true");
  drag("UCS", 40, 110);
  letGo();
  await user.click(button("OK"));

  await customize("More in Reference geometry");
  await user.click(button("Reset to default"));
  await user.click(button("Cancel"));
  expect(kept().reference.column).toEqual(["ucs"]);
  await customize("More in Reference geometry");
  await user.click(button("Reset to default"));
  await user.click(button("OK"));
  expect(kept()).toEqual({});
  expect(screen.queryByRole("heading", { name: "Reference geometry" })).toBeNull();
});

test("a row stays with nothing in it, and isn't grey", async () => {
  const { flapOut } = defaultOf("reference");
  act(() => keepTools("reference", { column: flapOut, flapOut: [] }));
  const row = button("More in Reference geometry");
  expect(row.getAttribute("aria-description")).toBeNull();
  await user.click(row);
  expect(await screen.findByText("All of its tools are in sight.")).toBeDefined();
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);

  // The keyboard then starts with the tools in the column.
  await user.click(screen.getByRole("menuitem", { name: "Customize" }));
  await waitFor(() => expect(document.activeElement).toBe(button("Plane")));
});

test("what is half done is still there after the panel was folded", async () => {
  await customize("Reference geometry");
  drag("Axis", 40, 110);
  letGo();
  act(() => noteSqueezed("left", true));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Escape}"); // For something else, as this can't be seen.
  act(() => noteSqueezed("left", false));
  expect(await screen.findByRole("dialog")).toBeDefined();
  expect(namesIn(section("Reference geometry"))).toContain("Axis");
});
