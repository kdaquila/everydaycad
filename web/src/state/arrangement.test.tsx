import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { useServer } from "@/server/store";

import { KEPT, keepDragged, resetPanels, restorePanels } from "./arrangement";
import { canUndo } from "./file";
import { openForTest } from "./openForTest";
import { choosePanel, hidePanel, PANELS, showPanel, startingWindow, useWindow } from "./window";

const setWidth = (width: number) => vi.stubGlobal("innerWidth", width);

beforeEach(() => {
  setWidth(1366);
  localStorage.clear();
  openForTest();
  restorePanels();
  useWindow.setState({ notice: "" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const now = () => useWindow.getState();
/** What the browser has, if the panels aren't as they are at first. */
const kept = () => JSON.parse(localStorage.getItem(KEPT) ?? "null") as unknown;

/** Opens Material, makes the column wider, and folds the tools. */
function rearrange() {
  showPanel("material");
  hidePanel("tools");
  keepDragged({ open: {}, sizes: { right: 400 } });
}

test("Reset panels in the View menu puts them back to how they are at first", async () => {
  const { shows, tabs, front, open } = startingWindow(1366);
  render(<App />);
  act(rearrange);
  act(() => choosePanel("left", "history"));
  act(() => screen.getByRole("menuitem", { name: "View" }).focus());
  fireEvent.click(screen.getByRole("menuitem", { name: "View" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Reset panels" }));

  expect(now()).toMatchObject({ shows, tabs, front, open, opened: undefined });
  expect(now().sizes).toEqual({});
  expect(kept()).toBeNull();
});

test("the app opens with the arrangement that was left", () => {
  rearrange();
  choosePanel("right", "history");
  const { shows, tabs, front, open, sizes } = now();
  const left = { shows, tabs, front, open, sizes };
  const inBrowser = localStorage.getItem(KEPT)!;

  useWindow.setState(startingWindow(1366));
  localStorage.setItem(KEPT, inBrowser);
  restorePanels();
  expect(now()).toMatchObject(left);
});

test("what browsers still have from saved layouts is ignored", () => {
  const mine = { name: "Mine", ...startingWindow(1366), sizes: { right: 500 } };
  localStorage.setItem("everydaycad.layouts", JSON.stringify([mine]));
  // The one that was picked last had its name here.
  const open = { left: false, right: true, under: true, bottom: true };
  localStorage.setItem(KEPT, JSON.stringify({ picked: "Mine", shows: {}, open, sizes: {} }));
  restorePanels();
  expect(now()).toMatchObject({ open, sizes: {} });
  runCommand(commandOf("resetPanels"));
  expect(now()).toMatchObject({ open: startingWindow(1366).open, sizes: {} });
});

test("every change is kept right away", () => {
  rearrange();
  restorePanels();

  expect(now().open).toMatchObject({ under: true, left: false });
  expect(now().sizes).toEqual({ right: 400 });
});

test("panels that nobody moved follow the size of the window", () => {
  rearrange();
  resetPanels();
  setWidth(700);
  restorePanels();

  expect(now().open).toMatchObject({ left: true, right: false });
  expect(kept()).toBeNull();
});

test("a panel that is dragged back to its usual size isn't a change", () => {
  keepDragged({ open: { left: true }, sizes: { left: 240 } });
  expect(kept()).toMatchObject({ sizes: { left: 240 } });

  keepDragged({ open: { left: true }, sizes: { left: 176 } });
  expect(kept()).toBeNull();
});

test("a damaged or older arrangement is used as far as it goes", () => {
  const old = { open: { tools: false, gone: true }, sizes: { model: "wide", notes: -4 } };
  localStorage.setItem(KEPT, JSON.stringify(old));
  restorePanels();
  expect(now().open).toEqual({ ...startingWindow(1366).open, left: false });
  expect(now().sizes).toEqual({});

  for (const broken of ['{"open":[', "7", '"x"', "[]", "{}", '{"open":null,"sizes":[]}']) {
    localStorage.setItem(KEPT, broken);
    restorePanels();
    expect(now()).toMatchObject({ open: startingWindow(1366).open, sizes: {} });
  }
});

test("without room in the browser it still works", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  restorePanels();
  rearrange();
  expect(now().sizes).toEqual({ right: 400 });
  resetPanels();
  expect(now().sizes).toEqual({});
});

test("how the panels are has nothing to do with the file", () => {
  const { file, saved } = useServer.getState();
  rearrange();
  resetPanels();

  expect(useServer.getState()).toMatchObject({ saved });
  expect(useServer.getState().file).toBe(file);
  expect(canUndo()).toBe(false);
});

/** Every panel, in the order of the places. */
const everywhere = () => [...Object.values(now().shows), ...now().tabs];

test("which panel is where is kept, and which tab is in front", () => {
  choosePanel("under", "history");
  showPanel("material");
  restorePanels();
  expect(now().shows.under).toBe("history");
  expect(now().tabs).toEqual(["steps", "variables", "material", "cameras"]);
  expect(now().front).toBe("material");

  // Also a tab that can't be seen, as its place is folded.
  resetPanels();
  showPanel("history");
  hidePanel("history");
  restorePanels();
  expect(now().front).toBe("history");
});

const before = { tools: true, model: true, material: true, notes: false, history: false };

/** Opens with what was kept before panels could change places. */
function openWith(open: object, others = {}) {
  localStorage.setItem(KEPT, JSON.stringify({ open: { ...before, ...open }, ...others }));
  restorePanels();
}

test("an arrangement from before panels could change places is carried over", () => {
  const sizes = { tools: 200, model: 400, material: 300, notes: 150, variables: 260 };
  openWith({ tools: false, notes: true, history: true, variables: false }, { sizes });
  expect(now()).toMatchObject({
    open: { left: false, right: true, under: true, bottom: true },
    sizes: { left: 200, right: 400, under: 300, bottom: 260 },
    front: "history",
  });
  expect(everywhere()).toEqual([...PANELS]);

  openWith({ variables: true, history: true }, { sizes });
  expect(now().open).toEqual({ left: true, right: true, under: true, bottom: true });
  expect(now().front).toBe("variables");
  // Its column was folded, so nobody saw the history.
  openWith({ model: false, history: true });
  expect(now().open).toMatchObject({ right: false, bottom: false });
});

test("every panel is in one place, whatever was kept", () => {
  const all = PANELS.toSorted();
  for (const given of [
    { shows: {} },
    { shows: { left: "notes", right: "notes", under: 3 }, tabs: "x", front: "gone" },
    { shows: { left: "outline" }, tabs: [...PANELS, ...PANELS, null], front: "outline" },
    { shows: { left: "gone", right: "tools", under: "outline" }, tabs: [], front: 7 },
  ]) {
    localStorage.setItem(KEPT, JSON.stringify(given));
    restorePanels();
    expect(everywhere().toSorted()).toEqual(all);
    expect(now().tabs).toHaveLength(4);
    expect(now().tabs).toContain(now().front);
  }
});

test("an arrangement from when there was a panel for notes opens well without it", () => {
  const { sizes, open } = { sizes: { bottom: 300 }, open: startingWindow(1366).open };
  const inFront = {
    shows: { left: "tools", right: "outline", under: "material" },
    tabs: ["variables", "notes", "history"],
    front: "notes",
    open: { ...open, bottom: true },
    sizes,
  };
  const atSide = {
    shows: { left: "tools", right: "notes", under: "history" },
    tabs: ["variables", "outline", "material"],
    front: "material",
    open: { ...open, under: true },
    sizes,
  };
  localStorage.setItem(KEPT, JSON.stringify(inFront));
  restorePanels();
  render(<App />);
  expect(now()).toMatchObject({
    ...inFront,
    // What is newer than that is where it usually is.
    tabs: ["steps", "variables", "history", "cameras"],
    front: "steps",
  });
  expect(screen.getAllByRole("tab").map(({ textContent }) => textContent)).toEqual([
    "Steps",
    "Variables",
    "History",
    "Cameras",
  ]);

  // The side that had it shows what is usually there, and all else is as it was.
  localStorage.setItem(KEPT, JSON.stringify(atSide));
  act(restorePanels);
  expect(now()).toMatchObject({
    ...atSide,
    shows: { ...atSide.shows, right: "outline" },
    tabs: ["steps", "variables", "material", "cameras"],
  });
  expect(everywhere().toSorted()).toEqual(PANELS.toSorted());

  // Before panels could change places, it could be the only one that was open at the bottom.
  const alone = { ...before, notes: true, variables: false };
  localStorage.setItem(KEPT, JSON.stringify({ open: alone, sizes: {} }));
  act(restorePanels);
  expect(now().open).toEqual({ left: true, right: true, under: true, bottom: false });
  expect(now().front).toBe("steps");
});
