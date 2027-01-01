import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { newFile } from "@/state/edits";
import { resetPanels } from "@/state/arrangement";
import { openForTest } from "@/state/openForTest";
import {
  isShown,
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

test("every panel is in its own place, and its name is only a name", () => {
  expect(placeAt("left").getByText("Pen")).toBeDefined();
  expect(placeAt("right").getByRole("button", { name: /^Current document/ })).toBeDefined();
  expect(placeAt("under").getByText("No part selected")).toBeDefined();
  expect(tabs()).toEqual(["Steps", "Variables", "History", "Cameras"]);
  for (const name of ["Tools", "Outline", "Material"]) {
    expect(screen.getByRole("heading", { level: 2, name: new RegExp(`^${name}`) })).toBeDefined();
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});

test("typed text stays through another tab, a fold and a reset", async () => {
  act(() => showPanel("variables"));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.keyboard("2 walls{Enter}");

  act(() => showPanel("history"));
  act(() => setPlace("bottom", false));
  act(resetPanels);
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
  await user.keyboard("{ArrowRight}");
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

test("a command opens its panel, with its tab in front, and then folds it", () => {
  act(() => {
    for (const place of ["left", "right", "under", "bottom"] as const) setPlace(place, false);
  });
  act(() => runCommand(commandOf("material")));
  expect(isShown("material")).toBe(true); // It is under the Outline, so that opens too.
  expect(now().open).toEqual({ left: false, right: true, under: true, bottom: false });
  act(() => startRename("document-1"));
  expect(isShown("outline")).toBe(true);

  // Behind another tab, the command brings it to the front. In front, it folds.
  act(() => showPanel("steps"));
  act(() => runCommand(commandOf("history")));
  expect(now().front).toBe("history");
  act(() => runCommand(commandOf("history")));
  expect(now().open.bottom).toBe(false);
});
