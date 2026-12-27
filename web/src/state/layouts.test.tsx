import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { useServer } from "@/server/store";

import { canUndo } from "./file";
import {
  canBringBack,
  deleteLayout,
  isChanged,
  keepDragged,
  LAST,
  pickedLayout,
  renameLayout,
  restoreLayouts,
  SAVED,
  saveLayout,
  showLayout,
  useLayouts,
} from "./layouts";
import { openForTest } from "./openForTest";
import { setPanel, startingWindow, useWindow } from "./window";

const user = userEvent.setup();
const setWidth = (width: number) => vi.stubGlobal("innerWidth", width);

beforeEach(() => {
  setWidth(1366);
  localStorage.clear();
  openForTest();
  restoreLayouts();
  useWindow.setState({ notice: "" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const now = () => useWindow.getState();
const names = () => useLayouts.getState().saved.map(({ name }) => name);
const hasChanged = () => isChanged(now(), pickedLayout());

/** Opens Material, makes the column wider, and folds the tools. */
function rearrange() {
  setPanel("material", true);
  setPanel("tools", false);
  keepDragged({ open: {}, sizes: { model: 400 } });
}

/** Clicks a line in the menu of layouts. */
async function choose(line: RegExp) {
  // Not `user.click`: without a layout, the divider between the panels takes it.
  fireEvent.click(screen.getByRole("button", { name: /^Layout: / }));
  fireEvent.click(await screen.findByRole("menuitem", { name: line }));
}

test("a layout is saved, picked, updated, renamed, deleted and brought back from the menu", async () => {
  render(<App />);
  act(rearrange);
  expect(screen.getByRole("button", { name: "Layout: Model (changed)" })).toBeDefined();

  await choose(/^Save layout/);
  await user.type(await screen.findByLabelText("Name"), "Materials{Enter}");
  expect(screen.getByRole("button", { name: "Layout: Materials" })).toBeDefined();

  await choose(/^Model/);
  expect(now()).toMatchObject({ open: startingWindow(1366).open, sizes: {} });
  await choose(/^Materials/);
  expect(now().open).toMatchObject({ material: true, tools: false });
  expect(now().sizes).toEqual({ model: 400 });

  act(() => setPanel("notes", true));
  await choose(/^Update Materials/);
  expect(useLayouts.getState().saved[0]?.open.notes).toBe(true);

  await choose(/^Rename Materials/);
  const field = await screen.findByLabelText("Name");
  await user.clear(field);
  await user.type(field, "Looks{Enter}");
  expect(names()).toEqual(["Looks"]);
  expect(screen.getByRole("button", { name: "Layout: Looks" })).toBeDefined();

  await choose(/^Delete Looks/);
  expect(names()).toEqual([]);
  expect(now().open.material).toBe(true);
  await choose(/^Bring back Looks/);
  expect(names()).toEqual(["Looks"]);
  expect(hasChanged()).toBe(false);
});

test("Model can't be updated, renamed or deleted, and its name is taken", async () => {
  render(<App />);
  act(rearrange);

  for (const line of [/^Update layout/, /^Rename layout/, /^Delete layout/]) {
    await choose(line);
    expect(screen.getAllByText(/Model always stays the same/)).not.toHaveLength(0);
    await user.keyboard("{Escape}");
  }
  await choose(/^Save layout/);
  await user.type(await screen.findByLabelText("Name"), "model{Enter}");

  expect(screen.getAllByText("Model is always there. Use another name.")).not.toHaveLength(0);
  expect(names()).toEqual([]);
});

test("the app opens with the arrangement that was left, saved or not", () => {
  saveLayout("Mine");
  rearrange();
  const left = { open: now().open, sizes: now().sizes };

  useWindow.setState(startingWindow(1366));
  localStorage.setItem(LAST, JSON.stringify({ picked: "Mine", ...left }));
  restoreLayouts();

  expect(now()).toMatchObject(left);
  expect(pickedLayout().name).toBe("Mine");
  expect(hasChanged()).toBe(true);
});

test("every change is kept right away", () => {
  rearrange();
  restoreLayouts();

  expect(now().open).toMatchObject({ material: true, tools: false });
  expect(now().sizes).toEqual({ model: 400 });
});

test("an untouched Model follows the size of the window", () => {
  rearrange();
  showLayout("Model");
  setWidth(700);
  restoreLayouts();

  expect(now().open).toMatchObject({ tools: true, model: false });
  expect(hasChanged()).toBe(false);
});

test("a panel that is dragged back to its usual size isn't a change", () => {
  keepDragged({ open: { tools: true }, sizes: { tools: 240 } });
  expect(hasChanged()).toBe(true);

  keepDragged({ open: { tools: true }, sizes: { tools: 176 } });
  expect(hasChanged()).toBe(false);
});

test("a layout that another window deleted can't be renamed, and a taken name isn't brought back", () => {
  saveLayout("Mine");
  deleteLayout();
  expect(canBringBack(useLayouts.getState())).toBe(true);
  saveLayout("Mine");
  expect(canBringBack(useLayouts.getState())).toBe(false);

  localStorage.setItem(SAVED, "[]");
  renameLayout("Mine", "Yours");
  expect(names()).toEqual([]);
  expect(now().notice).toBe("Mine was deleted in another window.");
});

test("a damaged or older layout is used as far as it goes", () => {
  localStorage.setItem(LAST, '{"picked":"Old","open":[');
  localStorage.setItem(
    SAVED,
    JSON.stringify([
      { name: "Old", open: { tools: false, gone: true }, sizes: { model: "wide", notes: -4 } },
      { name: "Bare" },
      { name: "old" },
      { name: "Model", open: {} },
      { name: 7 },
      null,
      "x",
    ]),
  );
  restoreLayouts();
  expect(now()).toMatchObject({ open: startingWindow(1366).open, sizes: {} });
  expect(names()).toEqual(["Old", "Bare"]);

  showLayout("Old");
  expect(now().open).toEqual({ ...startingWindow(1366).open, tools: false });
  expect(now().sizes).toEqual({});

  for (const broken of ["7", '"x"', "[]", "{}", '{"picked":3,"open":null,"sizes":[]}']) {
    localStorage.setItem(LAST, broken);
    localStorage.setItem(SAVED, broken);
    restoreLayouts();
    expect(names()).toEqual([]);
    expect(pickedLayout().name).toBe("Model");
    expect(now().open).toEqual(startingWindow(1366).open);
  }
});

test("without room in the browser it still works, and says that it isn't kept", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  restoreLayouts();
  rearrange();
  saveLayout("One");
  saveLayout("Two");

  expect(names()).toEqual(["One", "Two"]);
  expect(now().notice).toMatch(/didn't keep/);
  showLayout("Model");
  showLayout("One");
  expect(now().sizes).toEqual({ model: 400 });
});

test("two windows of the app don't overwrite each other's layouts", () => {
  const other = { name: "Other", ...startingWindow(1366) };
  localStorage.setItem(SAVED, JSON.stringify([other]));
  saveLayout("Mine");
  expect(names()).toEqual(["Other", "Mine"]);

  localStorage.setItem(SAVED, JSON.stringify([other]));
  window.dispatchEvent(new StorageEvent("storage", { key: SAVED }));
  expect(names()).toEqual(["Other"]);
  expect(pickedLayout().name).toBe("Model");
});

test("layouts have nothing to do with the file", () => {
  const { file, saved } = useServer.getState();
  rearrange();
  saveLayout("Mine");
  showLayout("Model");

  expect(useServer.getState()).toMatchObject({ saved });
  expect(useServer.getState().file).toBe(file);
  expect(canUndo()).toBe(false);
});
