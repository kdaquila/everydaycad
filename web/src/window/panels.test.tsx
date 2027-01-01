import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { newFile } from "@/state/edits";
import { MODEL, showLayout } from "@/state/layouts";
import { openForTest } from "@/state/openForTest";
import {
  addUnder,
  choosePanel,
  isShown,
  PANELS,
  type Place,
  setPlace,
  showPanel,
  startingWindow,
  startRename,
  useWindow,
} from "@/state/window";
import { useView } from "@/view/view";

const user = userEvent.setup({ delay: null });
const now = () => useWindow.getState();

beforeEach(() => {
  openForTest({ ...newFile("Document 1"), variables: [{ name: "wall", value: 3 }] });
  useWindow.setState(startingWindow(1366));
  render(<App />);
});
afterEach(cleanup);

const placeAt = (place: Place) => within(document.getElementById(`${place}-panel`)!);
const tabs = () => screen.getAllByRole("tab").map(({ textContent }) => textContent);
const frontTab = () => screen.getByRole("tab", { selected: true }).textContent;

/** Two panels at the right, with the materials as the second one. */
const split = () =>
  act(() => {
    addUnder();
    choosePanel("under", "materials");
  });

/** Picks another panel in the menu under a panel's name. */
async function change(from: string, to: string) {
  // Not `user.click`: without a layout, the divider between the panels takes it.
  fireEvent.click(screen.getByRole("button", { name: from }));
  fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`^${to}`) }));
}

test("the name of a panel is a menu that swaps it with a tab at the bottom", async () => {
  split();
  expect(tabs()).toEqual(["Steps", "Variables", "History", "Cameras"]);
  act(() => showPanel("steps"));
  act(() => setPlace("bottom", false));
  await change("Materials", "History");

  expect(tabs()).toEqual(["Steps", "Variables", "Materials", "Cameras"]);
  expect(frontTab()).toBe("Steps");
  expect(placeAt("under").getByText(/^Looking it up/)).toBeDefined();
  act(() => showPanel("materials"));
  expect(placeAt("bottom").getByRole("grid", { name: "Materials" })).toBeDefined();
  act(() => setPlace("bottom", false));
  expect(now().open).toMatchObject({ under: true, bottom: false }); // Choosing one unfolds it.
});

test("what takes the place of the front tab is in front, and sides swap with each other", async () => {
  split();
  act(() => showPanel("variables"));
  await change("Tools", "Variables");
  expect(frontTab()).toBe("Tools");
  expect(placeAt("left").getByLabelText("Name")).toHaveProperty("value", "wall");
  expect(placeAt("bottom").getByText("Pen")).toBeDefined();

  await change("Outline", "Variables");
  expect(now().shows).toEqual({ left: "outline", right: "variables", under: "materials" });
  expect(placeAt("left").getByRole("button", { name: /^Current document/ })).toBeDefined();
  expect(tabs()).toEqual(["Steps", "Tools", "History", "Cameras"]);
});

test("any swaps leave every panel in one place, and drawn once", () => {
  split();
  for (const name of [...PANELS, ...PANELS.toReversed()])
    for (const side of ["left", "right", "under"] as const) {
      act(() => choosePanel(side, name));
      const { shows, tabs: atBottom, front } = now();
      expect(shows[side]).toBe(name);
      expect([...Object.values(shows), ...atBottom].toSorted()).toEqual(PANELS.toSorted());
      expect(atBottom).toContain(front);
      expect(isShown(name)).toBe(true);
    }
  expect(screen.getAllByText("Pen")).toHaveLength(1);
});

test("typed text stays through another tab, a swap and another layout", async () => {
  act(() => showPanel("variables"));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.keyboard("2 walls{Enter}");

  act(() => showPanel("history"));
  act(() => choosePanel("left", "variables"));
  act(() => showLayout(MODEL));
  act(() => showPanel("variables"));

  expect(screen.getByLabelText("Name")).toBe(name);
  expect(name).toHaveProperty("value", "2 walls");
});

test("arrow keys go through the tabs, and Enter unfolds them", async () => {
  act(() => setPlace("bottom", false));
  const [first] = screen.getAllByRole("tab");
  act(() => first!.focus());
  await user.keyboard("{ArrowRight}");
  expect(frontTab()).toBe("Variables");
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(frontTab()).toBe("History");
  expect(document.activeElement?.textContent).toBe("History");
  expect(now().open.bottom).toBe(false);

  await user.keyboard("{Enter}");
  expect(now().open.bottom).toBe(true);
  const shown = screen.getByRole("tabpanel", { name: "History" });
  expect(shown.textContent).toContain("Looking it up");
  expect(screen.getAllByRole("tabpanel")).toEqual([shown]);

  await user.keyboard("{Home}{End}");
  expect(frontTab()).toBe("Cameras");
  await user.keyboard("{ArrowRight}");
  expect(frontTab()).toBe("Steps");
  const { pose } = useView.getState();
  await user.keyboard("{Home}");
  expect(useView.getState().pose).toBe(pose); // Home isn't for the view here.
  await user.keyboard("{End}{Home}");
  expect(frontTab()).toBe("Steps");
});

test("the menu of a panel works by keyboard, which can go on from there", async () => {
  split();
  const name = screen.getByRole("button", { name: "Materials" });
  act(() => name.focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /^History/ });
  await user.keyboard("Hist{Enter}");

  expect(now().shows.under).toBe("history");
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(name.textContent).toBe("History");
});

test("a panel is opened wherever it is, with its tab in front", () => {
  split();
  act(() => {
    choosePanel("under", "outline");
    choosePanel("left", "history");
    choosePanel("right", "variables");
  });
  expect(now().tabs).toEqual(["steps", "materials", "tools", "cameras"]);
  act(() => {
    for (const place of ["left", "right", "under", "bottom"] as const) setPlace(place, false);
  });

  act(() => runCommand(commandOf("materials")));
  expect(isShown("materials")).toBe(true);
  act(() => runCommand(commandOf("history")));
  expect(now().open).toEqual({ left: true, right: false, under: false, bottom: true });
  act(() => startRename("document-1"));
  expect(isShown("outline")).toBe(true); // It is under Variables now, so that opens too.

  // Behind another tab, the command brings it to the front. In front, it folds.
  act(() => showPanel("tools"));
  act(() => runCommand(commandOf("materials")));
  expect(now().front).toBe("materials");
  act(() => runCommand(commandOf("materials")));
  expect(now().open.bottom).toBe(false);
});

test("the Outline has the whole right side, until a second panel goes below it", async () => {
  expect(document.getElementById("under-panel")).toBeNull();
  await change("Outline", "Second panel below");
  const { under } = now().shows;
  expect(under).toBeDefined();
  expect(document.getElementById("under-panel")).not.toBeNull();
  expect(now().tabs).not.toContain(under);

  await change("Variables", "Move to the bottom");
  expect(document.getElementById("under-panel")).toBeNull();
  expect(now().shows).toEqual({ left: "tools", right: "outline" });
  expect(now().tabs).toEqual(startingWindow(1366).tabs);
});
