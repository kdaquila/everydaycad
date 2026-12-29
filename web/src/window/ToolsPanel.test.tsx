import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { TOOL_SECTIONS } from "@/commands/toolPlaces";
import { startOnPlane } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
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
/** What a screen reader says about a row that is lit or grey. */
const saidOf = (name: string) => row(name).getAttribute("aria-description");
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
  expect(lines()).toEqual([
    "Parallel",
    "Perpendicular",
    "Tangent",
    "Equal",
    "Symmetry",
    "Regular polygon",
  ]);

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
  expect(saidOf("More in Sketch")).toBe("Arc is in use");
  expect(saidOf("More in Constraints")).toBeNull();

  act(() => runCommand(commandOf("pen")));
  expect(saidOf("More in Sketch")).toBeNull();
});

const ALL_GREY = "None of these can be used right now. Click to see them.";

test("a row is grey while all of its tools are, and says so without being disabled", async () => {
  const more = row("More in Sketch");
  expect(saidOf("More in Sketch")).toBe(ALL_GREY);
  expect(more.className).toContain("text-unavailable");
  expect(more.getAttribute("aria-disabled")).toBeNull();
  await user.hover(more);
  expect(await screen.findByText(ALL_GREY)).toBeDefined();

  openSketch();
  expect(row("More in Sketch")).toBe(more);
  expect(saidOf("More in Sketch")).toBeNull();
  expect(more.className).not.toContain("text-unavailable");
  await waitFor(() => expect(screen.queryByText(ALL_GREY)).toBeNull());
});

test("the card of a grey row stays away from its open menu", async () => {
  await openRow("More in Sketch");
  await user.hover(document.body);
  await user.hover(row("More in Sketch"));
  await act(() => new Promise((done) => setTimeout(done, 700))); // Longer than a card takes.
  expect(screen.getByRole("menu")).toBeDefined();
  expect(screen.queryByText(ALL_GREY)).toBeNull();
});

test("Reference geometry goes grey like the others", () => {
  expect(saidOf("Reference geometry")).toBeNull();
  act(() => useServer.setState({ name: null, file: null }));
  expect(saidOf("Reference geometry")).toBe(ALL_GREY);
});

test("a grey row opens with only the keyboard", async () => {
  act(() => row("More in Constraints").focus());
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name: "More in Constraints" });
  await waitFor(() => expect(document.activeElement).toBe(menu));
  // Its tools are grey, but can be gone through.
  const parallel = screen.getByRole("menuitem", { name: "Parallel" });
  await user.keyboard("{ArrowDown}");
  await waitFor(() => expect(document.activeElement).toBe(parallel));
  expect(await screen.findAllByText("Open a sketch first.")).not.toHaveLength(0);
});

test("a flap-out works with only the keyboard", async () => {
  openSketch();
  act(() => row("More in Sketch").focus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Circle/));
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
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
