import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { useServer } from "@/server/store";

import { KEPT, keepDragged, resetPanels, restorePanels } from "./arrangement";
import { canUndo } from "./file";
import { openForTest } from "./openForTest";
import { hidePanel, showPanel, startingWindow, useWindow } from "./window";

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

/** Opens Materials, makes the Outline wider, and folds the tools. */
function rearrange() {
  showPanel("materials");
  hidePanel("tools");
  keepDragged({ open: {}, sizes: { right: 400 } });
}

test("Reset panels in the View menu puts them back to how they are at first", async () => {
  const { front, open } = startingWindow(1366);
  render(<App />);
  act(rearrange);
  act(() => showPanel("history"));
  act(() => screen.getByRole("menuitem", { name: "View" }).focus());
  fireEvent.click(screen.getByRole("menuitem", { name: "View" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Reset panels" }));

  expect(now()).toMatchObject({ front, open, opened: undefined });
  expect(now().sizes).toEqual({});
  expect(kept()).toBeNull();
});

test("the app opens with the arrangement that was left", () => {
  rearrange();
  showPanel("history");
  const { front, open, sizes } = now();
  const left = { front, open, sizes };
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
  const open = { left: false, right: true, bottom: true };
  // The Material panel was under the Outline then.
  const before = { ...open, under: true };
  localStorage.setItem(
    KEPT,
    JSON.stringify({ picked: "Mine", shows: {}, open: before, sizes: {} }),
  );
  restorePanels();
  expect(now().open).toEqual(open);
  expect(now().sizes).toEqual({});
  runCommand(commandOf("resetPanels"));
  expect(now()).toMatchObject({ open: startingWindow(1366).open, sizes: {} });
});

test("every change is kept right away", () => {
  rearrange();
  restorePanels();

  expect(now()).toMatchObject({ front: "materials", open: { left: false } });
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
  const old = {
    open: { left: false, right: "no", gone: true },
    sizes: { right: "wide", bottom: -4 },
  };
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

test("which tab is in front is kept, also if it can't be seen as its place is folded", () => {
  showPanel("history");
  hidePanel("history");
  restorePanels();
  expect(now().front).toBe("history");
  expect(now().open.bottom).toBe(false);
});

test("an arrangement from when panels could be anywhere still opens with each in its own place", () => {
  const atSide = {
    shows: { left: "history", right: "variables", under: "outline" },
    tabs: ["steps", "material", "tools", "cameras"],
    front: "tools",
    open: { left: true, right: true, bottom: true },
    sizes: { bottom: 300 },
  };
  localStorage.setItem(KEPT, JSON.stringify(atSide));
  restorePanels();
  expect(now()).toMatchObject({ front: "steps", open: atSide.open, sizes: { bottom: 300 } });

  render(<App />);
  const titles = screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent);
  expect(titles).toEqual(["Tools", "Outline"]);
  expect(screen.getAllByRole("tab").map(({ textContent }) => textContent)).toEqual([
    "Steps",
    "Variables",
    "Materials",
    "History",
    "Cameras",
  ]);
});
