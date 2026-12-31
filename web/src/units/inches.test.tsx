import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile } from "@/format";
import { DRAFT } from "@/server/drafts";
import { useServer } from "@/server/store";
import { labelText } from "@/sketch/dimensions/geometry";
import { newFile } from "@/state/edits";
import { canUndo, hasUnsavedDraft, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { changeSettings, restoreSettings } from "./settings";

/* Inches in the page: the Units menu, the Settings window, and what shows and takes sizes. */

const user = userEvent.setup({ delay: null });
const file: EcadFile = {
  ...newFile("Shelf"),
  variables: [
    { name: "wide", value: "24 in" },
    { name: "count", value: 3 },
  ],
};
const { change } = useServer.getState();

beforeEach(() => {
  localStorage.clear();
  restoreSettings();
  useWindow.setState(startingWindow(1366));
  useServer.setState({ change: (next) => useServer.setState({ file: next }) });
  openForTest(file);
});
afterEach(() => {
  cleanup();
  useServer.setState({ change });
});

const inInches = () => runCommand(commandOf("unitInches"));
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
function type(name: string, typed: string) {
  fireEvent.focus(field(name));
  fireEvent.change(field(name), { target: { value: typed } });
  fireEvent.blur(field(name));
}

test("Units in the File menu changes how the open file is shown, in one step to undo", async () => {
  render(<App />);
  act(() => screen.getByRole("menuitem", { name: "File" }).focus());
  await user.keyboard("{Enter}");
  act(() => screen.getByRole("menuitem", { name: "Units" }).focus());
  await user.keyboard("{ArrowRight}");
  expect((await screen.findByRole("menuitem", { name: /Millimeters/ })).textContent).toContain("✓");
  await user.click(screen.getByRole("menuitem", { name: /Inches/ }));
  expect(openFile()).toEqual({ ...file, unit: "in" });
  expect(screen.getByText(/^Grid .* in$/)).toBeTruthy();

  act(() => void undo());
  expect(openFile()).toBe(file);
  expect(canUndo()).toBe(false);
  expect(screen.getByText(/^Grid .* mm$/)).toBeTruthy();
});

test("a variable keeps being a length, or a number without a unit", () => {
  render(<App />);
  act(() => useWindow.setState({ open: { ...useWindow.getState().open, bottom: true } }));
  expect(field("Value of wide").value).toBe("24 in");
  act(inInches);
  expect(field("Value of wide").value).toBe("24");
  type("Value of wide", "3/4");
  type("Value of count", "4");
  expect(openFile()?.variables.map(({ value }) => value)).toEqual(["3/4 in", 4]);
  act(() => runCommand(commandOf("unitMillimeters")));
  expect(field("Value of wide").value).toBe("3/4 in");
});

const labels = () => [
  labelText("radius", 19.05, 19.05),
  labelText("horizontal", "1 1/2 in", 38.1),
  labelText("horizontal", "wide + 2", 611.6),
  labelText("angle", 45, 45),
];

test("labels in a sketch say inches, and angles stay degrees", () => {
  inInches();
  expect(labels()).toEqual(["R 3/4", "1 1/2", "wide + 2 mm = 24.0787", "45°"]);
  changeSettings({ hasFractions: false });
  expect(labels()[0]).toBe("R 0.75");
});

test("the Settings window sets the unit of new files, and of a draft that is still empty", async () => {
  const empty = newFile("Document 1");
  openForTest(empty);
  useServer.setState({ name: `${DRAFT}1` });
  render(<App />);
  act(() => runCommand(commandOf("settings")));
  await user.selectOptions(await screen.findByLabelText("New files"), "Inches");
  expect(openFile()).toEqual({ ...empty, unit: "in" });
  expect([canUndo(), hasUnsavedDraft()]).toEqual([false, false]);

  // A draft from the server that says nothing yet gets it too, and one with work in it doesn't.
  await act(async () => useServer.setState({ name: `${DRAFT}2`, file: empty }));
  expect(openFile()?.unit).toBe("in");
  await act(async () => useServer.setState({ name: `${DRAFT}3`, file }));
  expect(openFile()).toBe(file);
});
