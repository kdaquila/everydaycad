import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import { areAxesShown, isKindShown } from "@/hiding/mode";
import { useHiding } from "@/hiding/state";
import { useRender } from "@/render/state";
import { closeSection } from "@/section/mode";
import { boxForTest } from "@/section/solidsForTest";
import { useSection } from "@/section/state";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { gridNow } from "@/units/now";
import { restoreSettings } from "@/units/settings";
import { HOME } from "@/view/orbit";
import { isOrthographic, useView } from "@/view/view";

import { NothingShows } from "./NothingShows";
import { ViewBar } from "./ViewBar";

const user = userEvent.setup({ delay: null });

beforeEach(() => {
  useHiding.setState(useHiding.getInitialState(), true);
  localStorage.clear();
  restoreSettings();
  openForTest();
  useSection.setState(useSection.getInitialState(), true);
  useRender.setState(useRender.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ ...useView.getInitialState(), pose: HOME });
  render(<ViewBar />);
});
afterEach(cleanup);

test("the toolbar has two menus", () => {
  const buttons = within(screen.getByRole("toolbar", { name: "View" })).getAllByRole("button");
  expect(buttons.map(({ textContent }) => textContent)).toEqual(["View", "Display"]);
});

async function openMenu(name: "View" | "Display") {
  await user.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog", { name });
}
const openOptions = () => openMenu("View");

test("View has Snapping, and the rest in sections, each line with its key", async () => {
  const options = await openOptions();
  expect(options.querySelector("button")?.textContent).toMatch(/^Snapping/);
  const sections = within(options)
    .getAllByRole("group")
    .map((group) => [
      group.getAttribute("aria-label"),
      ...[...group.querySelectorAll("button")].map(({ textContent }) => textContent),
    ]);
  expect(sections).toEqual([
    ["Camera", "Reset viewH", "Zoom to fitHome", "Orthographic5"],
    ["Section", "Section view", "Edit section", "Flip section"],
    ["Show", "Grid✓", "Axes✓", "Bodies✓", "Sketches✓", "Reference geometry✓"],
  ]);
});

/** Goes through a menu with Tab, and gives back what it came by. Space is pressed on some. */
async function tabThrough(menu: HTMLElement, last: string, pressed: string[]) {
  const seen: string[] = [];
  menu.querySelector("button")?.focus();
  while (seen.at(-1) !== last && seen.length < 20) {
    if (seen.length) await user.tab();
    const now = document.activeElement;
    const label = now instanceof HTMLSelectElement ? now.labels[0]?.firstChild : undefined;
    seen.push(label?.textContent ?? now?.getAttribute("aria-label") ?? now?.textContent ?? "");
    if (pressed.includes(seen.at(-1)!)) await user.keyboard(" ");
  }
  return seen;
}

test("View works with only the keyboard, and stays open", async () => {
  screen.getByRole("button", { name: "View" }).focus();
  await user.keyboard("{Enter}");
  const options = await screen.findByRole("dialog", { name: "View" });
  const wasOrthographic = isOrthographic(useView.getState());
  const pressed = ["Orthographic", "Axes", "Bodies"];
  expect(await tabThrough(options, "Reference geometry", pressed)).toEqual([
    "Snapping",
    "Reset view",
    "Zoom to fit",
    "Orthographic",
    "Section view",
    "Edit section",
    "Flip section",
    "Grid",
    "Grid size",
    "Axes",
    "Bodies",
    "Sketches",
    "Reference geometry",
  ]);
  expect(isOrthographic(useView.getState())).toBe(!wasOrthographic);
  expect(areAxesShown()).toBe(false);
  expect(isKindShown("bodies")).toBe(false);
  expect(options.isConnected).toBe(true);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "View" }));
});

test("Display works with only the keyboard, and stays open", async () => {
  act(() => useRender.setState({ canRender: true }));
  const display = await openMenu("Display");
  const pressed = ["On", "Realistic"];
  expect(await tabThrough(display, "Take snapshot", pressed)).toEqual([
    "Off",
    "On",
    "Edge strength",
    "Simple",
    "Realistic",
    "Light",
    "Light angle",
    "Transparency",
    "Take snapshot",
  ]);
  // Pressing what is chosen already changes nothing.
  expect(useView.getState()).toMatchObject({ edges: true, shading: "realistic" });
  await user.selectOptions(within(display).getByRole("combobox", { name: "Light" }), "Workshop");
  await user.click(within(display).getByRole("button", { name: "Off" }));
  expect(useView.getState()).toMatchObject({ edges: false, light: "workshop" });
  expect(display.isConnected).toBe(true);
});

test("what has no use for now is grey, and says what it needs", async () => {
  const display = within(await openMenu("Display"));
  const light = () => display.getByRole("combobox", { name: "Light" });
  const strength = () => display.getByRole("slider", { name: "Edge strength" });
  expect(light()).toHaveProperty("disabled", true);
  // For the light and its angle.
  expect(display.getAllByText("Turn on Realistic first.")).toHaveLength(2);
  expect(whyNotRun(commandOf("workshop"))).toBe("Turn on Realistic first.");
  await user.click(display.getByRole("button", { name: "Realistic" }));
  expect(light()).toHaveProperty("disabled", false);

  expect(strength()).toHaveProperty("disabled", false);
  await user.click(display.getByRole("button", { name: "Off" }));
  expect(strength()).toHaveProperty("disabled", true);
  expect(display.getByText("Turn on Edges first.")).toBeTruthy();
});

test("the sliders go in percent, and dragged to 0 the transparency is remembered", async () => {
  const display = within(await openMenu("Display"));
  const strength = display.getByRole("slider", { name: "Edge strength" });
  expect(strength).toMatchObject({ value: "100", min: "10", max: "100" });
  fireEvent.change(strength, { target: { value: "30" } });
  expect(strength.getAttribute("aria-valuetext")).toBe("30%");
  expect(useView.getState().edgeStrength).toBe(0.3);

  const slider = display.getByRole("slider", { name: "Transparency" });
  expect(slider).toMatchObject({ value: "0", min: "0", max: "100" });
  const drag = (...values: number[]) => {
    fireEvent.pointerDown(slider);
    for (const value of values) fireEvent.change(slider, { target: { value } });
  };
  drag(20, 40);
  drag(20, 1, 0);
  expect(useView.getState()).toMatchObject({ transparency: 0, lastTransparency: 0.4 });

  const press = (key: string, value: number) => {
    fireEvent.keyDown(slider, { key });
    fireEvent.change(slider, { target: { value } });
  };
  act(() => slider.focus());
  press("ArrowUp", 1);
  press("ArrowUp", 2);
  press("ArrowDown", 1);
  press("ArrowDown", 0);
  expect(useView.getState()).toMatchObject({ transparency: 0, lastTransparency: 0.02 });
});

test("the light turns by whole degrees, in Realistic", async () => {
  act(() => useView.setState({ shading: "realistic" }));
  const display = within(await openMenu("Display"));
  const slider = () => display.getByRole("slider", { name: "Light angle" });
  const angle = slider();
  expect(angle).toMatchObject({ value: "0", min: "0", max: "360" });
  fireEvent.change(angle, { target: { value: "135" } });
  expect(angle.getAttribute("aria-valuetext")).toBe("135°");
  expect(useView.getState().lightAngle).toBe(135);
  await user.click(display.getByRole("button", { name: "Simple" }));
  expect(slider()).toHaveProperty("disabled", true);
});

test("Wireframe is Edges with a transparency of 100%, and goes back to solid", () => {
  useView.setState({ edges: false });
  const wireframe = commandOf("wireframe");
  expect(wireframe.isOn?.()).toBe(false);
  runCommand(wireframe);
  expect(useView.getState()).toMatchObject({ edges: true, transparency: 1 });
  expect(wireframe.isOn?.()).toBe(true);
  runCommand(wireframe);
  expect(useView.getState()).toMatchObject({ edges: true, transparency: 0 });
  useView.setState({ transparency: 0.3 });
  runCommand(wireframe);
  runCommand(wireframe);
  runCommand(commandOf("transparency"));
  expect(useView.getState().transparency).toBe(0.3);
});

const helper = () => screen.queryByRole("button", { name: "Turn on Edges" });
test("when nothing of the parts can be seen, it says why and helps", async () => {
  showBox();
  render(<NothingShows />);
  act(() => useView.setState({ transparency: 1 }));
  expect(helper()).toBeNull();
  act(() => useView.setState({ edges: false }));
  await user.click(helper()!);
  expect(useView.getState().edges).toBe(true);
  expect(helper()).toBeNull();
});

function showBox() {
  const file = newFile("Document 1");
  file.documents[0]!.parts = [{ id: "box", name: "Box" }];
  openForTest(file);
  const solid = boxForTest("box", [0, 0, 0], [20, 20, 20]);
  useServer.setState(({ solids }) => ({ solids: solids && { ...solids, parts: [solid] } }));
}

test("what can't be used says why, and does nothing", async () => {
  const options = within(await openOptions());
  const flip = options.getByRole("button", { name: "Flip section" });
  expect(flip.ariaDisabled).toBe("true");
  expect(document.getElementById(flip.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Turn on Section view first.",
  );
  await user.click(flip);
  expect(useSection.getState().section).toBeUndefined();
  expect(flip.isConnected).toBe(true);
});

test("a snapshot locks the view, and both menus with it", async () => {
  const picture = document.createElement("canvas");
  useRender.setState({
    render: { stage: "done", samples: 16, shown: 16, picture, parts: [] },
  });
  const display = within(await openMenu("Display"));
  expect(display.getByRole("combobox", { name: "Light" })).toHaveProperty("disabled", true);
  for (const slider of display.getAllByRole("slider"))
    expect(slider).toHaveProperty("disabled", true);
  for (const button of display.getAllByRole("button"))
    expect(button).toHaveProperty("disabled", true);
  await user.keyboard("{Escape}");

  const options = within(await openOptions());
  // Zoom to fit is for its picture.
  expect(options.getAllByText("Close the snapshot first.")).toHaveLength(12);
  expect(options.getByRole("button", { name: "Zoom to fit" }).ariaDisabled).not.toBe("true");
  expect(options.getByRole("checkbox", { name: "Orthographic" }).ariaDisabled).toBe("true");
});

test("it closes for the panel of the section, and stays open for the rest of it", async () => {
  showBox();
  // The first time, it asks where to cut.
  await user.click(within(await openOptions()).getByRole("checkbox", { name: "Section view" }));
  expect(useSection.getState().isOpen).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  act(closeSection);

  const options = await openOptions();
  const wasFlipped = useSection.getState().section?.isFlipped;
  await user.click(within(options).getByRole("button", { name: "Flip section" }));
  expect(useSection.getState().section?.isFlipped).toBe(!wasFlipped);
  for (const isOn of [false, true]) {
    await user.click(within(options).getByRole("checkbox", { name: "Section view" }));
    expect(useSection.getState().isOn).toBe(isOn);
  }
  expect(options.isConnected).toBe(true);

  await user.click(within(options).getByRole("button", { name: "Edit section" }));
  expect(useSection.getState().isOpen).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

const gridSize = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Grid size" });
const otherSize = () => screen.queryByRole<HTMLInputElement>("textbox", { name: /^Other size/ });

test("the grid size is Auto, a common one or any other, and the menu stays open", async () => {
  const options = await openOptions();
  expect(gridSize().selectedOptions[0]?.textContent).toBe("Auto (10 mm)");
  act(() => useView.setState({ pose: { ...HOME, distance: 20 } }));
  expect(gridSize().selectedOptions[0]?.textContent).toBe("Auto (1 mm)");
  await user.selectOptions(gridSize(), "5 mm");
  expect(gridNow(20).size).toBe(5);
  expect(otherSize()).toBeNull();

  // It starts with the one that shows, ready to type over.
  await user.selectOptions(gridSize(), "Other");
  expect(document.activeElement).toBe(otherSize());
  await user.keyboard("7{Enter}");
  expect(gridNow(20).size).toBe(7);
  expect(document.activeElement).toBe(otherSize());
  for (const [typed, problem] of [
    ["0", "This has to be more than 0."],
    ["-3", "This has to be more than 0."],
    ["abc", "Type a plain number."],
  ] as const) {
    await user.keyboard(`${typed}{Enter}`);
    expect(screen.getByText(problem)).toBeTruthy();
    expect(gridNow(20).size).toBe(7);
  }
  await user.clear(otherSize()!);
  await user.tab();
  expect(otherSize()?.value).toBe("7");
  expect(options.isConnected).toBe(true);

  await user.keyboard("{Escape}");
  await openOptions();
  expect(gridSize().value).toBe("other");
  await user.selectOptions(gridSize(), "Auto (1 mm)");
  expect(otherSize()).toBeNull();
  expect(gridNow(20).size).toBe(1);
});

test("in a file in inches the grid size is in inches, and remembered on its own", async () => {
  openForTest({ ...newFile("Shelf"), unit: "in" });
  await openOptions();
  await user.selectOptions(gridSize(), "1/8 in");
  expect(gridNow(20).size).toBe(3.175);
  await user.selectOptions(gridSize(), "Other");
  await user.keyboard("3/32{Enter}");
  expect(gridNow(20).size).toBeCloseTo(2.38125);
  // What it is turned into is selected as well, to type over.
  await user.keyboard("3 mm{Enter}");
  expect(otherSize()?.value).toBe("0.1181");
  await user.keyboard("3/8{Enter}");
  expect(gridNow(20).size).toBeCloseTo(9.525);

  // The field stays for a size that is in the list, also after the menu was closed.
  await user.keyboard("{Escape}");
  await openOptions();
  await user.click(otherSize()!);
  await user.keyboard("1/4{Enter}");
  expect(gridNow(20).size).toBe(6.35);
  expect(document.activeElement).toBe(otherSize());
  act(() => openForTest());
  expect(gridSize().value).toBe("auto");
});

test("without the grid, its size is grey and says why", async () => {
  const options = within(await openOptions());
  await user.selectOptions(gridSize(), "Other");
  await user.click(options.getByRole("checkbox", { name: "Grid" }));
  expect(gridSize().disabled).toBe(true);
  expect(otherSize()?.disabled).toBe(true);
  expect(options.getByText("Turn on Grid first.")).toBeTruthy();
  // The field comes back, and leaves the keyboard where it is.
  await user.keyboard(" ");
  expect(otherSize()?.disabled).toBe(false);
  expect(document.activeElement).toBe(options.getByRole("checkbox", { name: "Grid" }));
});
