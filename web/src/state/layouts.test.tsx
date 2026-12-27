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
import { choosePanel, hidePanel, PANELS, showPanel, startingWindow, useWindow } from "./window";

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
  showPanel("material");
  hidePanel("tools");
  keepDragged({ open: {}, sizes: { right: 400 } });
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
  expect(now().open).toMatchObject({ under: true, left: false });
  expect(now().sizes).toEqual({ right: 400 });

  act(() => showPanel("notes"));
  await choose(/^Update Materials/);
  expect(useLayouts.getState().saved[0]).toMatchObject({ open: { bottom: true }, front: "notes" });

  await choose(/^Rename Materials/);
  const field = await screen.findByLabelText("Name");
  await user.clear(field);
  await user.type(field, "Looks{Enter}");
  expect(names()).toEqual(["Looks"]);
  expect(screen.getByRole("button", { name: "Layout: Looks" })).toBeDefined();

  await choose(/^Delete Looks/);
  expect(names()).toEqual([]);
  expect(now().open.under).toBe(true);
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
  choosePanel("right", "notes");
  const { shows, tabs, front, open, sizes } = now();
  const left = { shows, tabs, front, open, sizes };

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

  expect(now().open).toMatchObject({ under: true, left: false });
  expect(now().sizes).toEqual({ right: 400 });
});

test("an untouched Model follows the size of the window", () => {
  rearrange();
  showLayout("Model");
  setWidth(700);
  restoreLayouts();

  expect(now().open).toMatchObject({ left: true, right: false });
  expect(hasChanged()).toBe(false);
});

test("a panel that is dragged back to its usual size isn't a change", () => {
  keepDragged({ open: { left: true }, sizes: { left: 240 } });
  expect(hasChanged()).toBe(true);

  keepDragged({ open: { left: true }, sizes: { left: 176 } });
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
  expect(now().open).toEqual({ ...startingWindow(1366).open, left: false });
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
  expect(now().sizes).toEqual({ right: 400 });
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

/** Every panel, in the order of the places. */
const everywhere = () => [...Object.values(now().shows), ...now().tabs];

test("a layout remembers which panel is where, and which tab is in front", () => {
  choosePanel("under", "history");
  showPanel("notes");
  saveLayout("Mine");
  expect(hasChanged()).toBe(false);
  showPanel("variables");
  expect(hasChanged()).toBe(true);

  showLayout("Model");
  expect(now()).toMatchObject({
    shows: { left: "tools", right: "outline", under: "material" },
    tabs: ["variables", "notes", "history"],
    front: "variables",
  });
  restoreLayouts();
  showLayout("Mine");
  expect(now().shows.under).toBe("history");
  expect(now().tabs).toEqual(["variables", "notes", "material"]);
  expect(now().front).toBe("notes");
});

test("which tab is in front only counts as a change while it can be seen", () => {
  showPanel("notes");
  hidePanel("notes");
  expect(hasChanged()).toBe(false);
  restoreLayouts();
  expect(now().front).toBe("notes"); // But it is kept.
});

const before = { tools: true, model: true, material: true, notes: false, history: false };

test("an arrangement and layouts from before panels could change places are carried over", () => {
  const sizes = { tools: 200, model: 400, material: 300, notes: 150, variables: 260 };
  localStorage.setItem(
    LAST,
    JSON.stringify({
      picked: "Old",
      open: { ...before, tools: false, notes: true, history: true, variables: false },
      sizes,
    }),
  );
  const old = { name: "Old", open: { ...before, variables: true, history: true }, sizes };
  const closed = { name: "Closed", open: { ...before, model: false, history: true }, sizes: {} };
  localStorage.setItem(SAVED, JSON.stringify([old, closed]));
  restoreLayouts();

  expect(now()).toMatchObject({
    open: { left: false, right: true, under: true, bottom: true },
    sizes: { left: 200, right: 400, under: 300, bottom: 260 },
    front: "notes",
  });
  expect(everywhere()).toEqual([...PANELS]);
  showLayout("Old");
  expect(now().open).toEqual({ left: true, right: true, under: true, bottom: true });
  expect(now().front).toBe("variables");
  // Its column was folded, so nobody saw the history.
  showLayout("Closed");
  expect(now().open).toMatchObject({ right: false, bottom: false });
});

test("every panel is in one place, whatever was kept", () => {
  const all = PANELS.toSorted();
  for (const kept of [
    { shows: {} },
    { shows: { left: "notes", right: "notes", under: 3 }, tabs: "x", front: "gone" },
    { shows: { left: "outline" }, tabs: [...PANELS, ...PANELS, null], front: "outline" },
    { shows: { left: "gone", right: "tools", under: "outline" }, tabs: [], front: 7 },
  ]) {
    localStorage.setItem(LAST, JSON.stringify(kept));
    restoreLayouts();
    expect(everywhere().toSorted()).toEqual(all);
    expect(now().tabs).toHaveLength(3);
    expect(now().tabs).toContain(now().front);
  }
});
