import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { TOOL_SECTIONS } from "@/commands/toolPlaces";
import { startOnPlane } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { openForTest } from "@/state/openForTest";
import { choosePanel, noteSqueezed, startingWindow, useWindow } from "@/state/window";

import { ToolsPanel } from "./ToolsPanel";

const user = userEvent.setup();

beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  openForTest();
  useWindow.setState(startingWindow(1366));
  render(<ToolsPanel />);
});
afterEach(cleanup);

const row = (name: string) => screen.getByRole("button", { name });
/** What a screen reader says about a row that is lit. */
const lit = (name: string) => row(name).getAttribute("aria-description");
const lines = () => screen.getAllByRole("menuitem").map(({ textContent }) => textContent);

async function openRow(name: string) {
  await user.click(row(name));
  return screen.findByRole("menu", { name });
}

function openSketch() {
  act(() => {
    runCommand(commandOf("sketch"));
    startOnPlane("XY");
  });
}

test("no tool is in the panel twice", () => {
  const all = TOOL_SECTIONS.flatMap(({ column, flapOut }) => [...column, ...flapOut]);
  expect(new Set(all).size).toBe(all.length);
});

test("a flap-out has the tools that aren't in the column, and opens while all are grey", async () => {
  expect(screen.queryByText("Tangent")).toBeNull();
  await user.hover(row("More in Constraints"));
  expect(screen.queryByRole("menu")).toBeNull();
  await openRow("More in Constraints");
  expect(lines()).toEqual(["Tangent", "Equal", "Symmetry", "Regular polygon"]);

  // A grey one says why, and neither runs nor closes it.
  const tangent = screen.getByRole("menuitem", { name: "Tangent" });
  expect(tangent.getAttribute("aria-disabled")).toBe("true");
  const reason = document.getElementById(tangent.getAttribute("aria-describedby")!);
  expect(reason?.textContent).toBe("Open a sketch first.");
  await user.click(tangent);
  expect(screen.getByRole("menu")).toBeDefined();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(row("More in Constraints")));
});

test("picking a tool closes the flap-out, and its row is lit while the tool is in use", async () => {
  openSketch();
  await openRow("More in Sketch");
  await user.click(screen.getByRole("menuitem", { name: "Arc" }));

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(useSketch.getState().tool).toBe("arc");
  expect(lit("More in Sketch")).toBe("Arc is in use");
  expect(lit("More in Constraints")).toBeNull();

  act(() => runCommand(commandOf("circle")));
  expect(lit("More in Sketch")).toBeNull();
});

test("a flap-out works with only the keyboard", async () => {
  openSketch();
  act(() => row("More in Sketch").focus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Arc"));
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(useSketch.getState().tool).toBe("polygon");
});

test("Reference geometry is one row without a heading", async () => {
  expect(screen.queryByRole("heading", { name: "Reference geometry" })).toBeNull();
  await openRow("Reference geometry");
  expect(lines()).toEqual(["Plane", "Axis", "Point in space", "UCS"]);
});

test("a flap-out opens to the left when the panel is on the right", async () => {
  act(() => choosePanel("right", "tools"));
  const menu = await openRow("More in Solid");
  expect(menu.dataset.side).toBe("left");
});

test("a flap-out closes when the panel folds for lack of room", async () => {
  await openRow("More in Solid");
  act(() => noteSqueezed("left", true));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});
