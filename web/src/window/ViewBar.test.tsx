import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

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
  useView.setState({ pose: HOME, shading: "edges", light: "studio", edgeOpacity: 1, xray: false });
  render(<ViewBar />);
});
afterEach(cleanup);

test("the toolbar has what you switch often, in groups", () => {
  const groups = [...screen.getByRole("toolbar", { name: "View" }).children].map((group) =>
    [...group.querySelectorAll("button")].map(({ ariaLabel }) => ariaLabel),
  );
  expect(groups).toEqual([
    ["Snapping"],
    ["X-ray", "Wireframe", "Shaded", "Shaded with edges", "Realistic", "View options"],
  ]);
});

async function openOptions() {
  await user.click(screen.getByRole("button", { name: "View options" }));
  return screen.findByRole("dialog", { name: "View options" });
}

test("the dropdown has the rest in sections, each line with its key", async () => {
  const options = await openOptions();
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
    ["Shaded with edges"],
    ["Realistic"],
  ]);
});

test("the options work with only the keyboard, stay open and never change the mode", async () => {
  screen.getByRole("button", { name: "View options" }).focus();
  await user.keyboard("{Enter}");
  const options = await screen.findByRole("dialog", { name: "View options" });
  const wasOrthographic = isOrthographic(useView.getState());
  const seen: (string | null | undefined)[] = [];
  options.querySelector("button")?.focus();
  while (seen.at(-1) !== "Light" && seen.length < 20) {
    if (seen.length) await user.tab();
    const now = document.activeElement;
    const { name } = now instanceof HTMLSelectElement ? { name: now.labels[0]?.firstChild } : {};
    seen.push(name?.textContent ?? now?.getAttribute("aria-label"));
    if (["Orthographic", "Axes", "Bodies"].includes(seen.at(-1) ?? "")) await user.keyboard(" ");
  }
  expect(seen).toEqual([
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
    "Edge opacity",
    "Light",
  ]);
  await user.selectOptions(within(options).getByRole("combobox", { name: "Light" }), "Workshop");

  expect(isOrthographic(useView.getState())).toBe(!wasOrthographic);
  expect(areAxesShown()).toBe(false);
  expect(isKindShown("bodies")).toBe(false);
  expect(useView.getState()).toMatchObject({ shading: "edges", light: "workshop" });
  expect(options.isConnected).toBe(true);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "View options" }));
});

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

test("a render locks the view, and the settings with it", async () => {
  const picture = document.createElement("canvas");
  useRender.setState({
    render: { stage: "done", samples: 16, shown: 16, picture, parts: [] },
  });
  const options = within(await openOptions());
  expect(options.getByRole("combobox", { name: "Light" })).toHaveProperty("disabled", true);
  expect(options.getByRole("slider", { name: "Edge opacity" })).toHaveProperty("disabled", true);
  // Zoom to fit is for its picture.
  expect(options.getAllByText("Close the render first.")).toHaveLength(13);
  expect(options.getByRole("button", { name: "Zoom to fit" }).ariaDisabled).not.toBe("true");
  expect(options.getByRole("checkbox", { name: "Orthographic" }).ariaDisabled).toBe("true");
});

test("it closes for the panel of the section, and stays open for the rest of it", async () => {
  const file = newFile("Document 1");
  file.documents[0]!.parts = [{ id: "box", name: "Box" }];
  openForTest(file);
  const solid = boxForTest("box", [0, 0, 0], [20, 20, 20]);
  useServer.setState(({ solids }) => ({ solids: solids && { ...solids, parts: [solid] } }));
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

test.each(["edges", "wireframe"] as const)(
  "the edge opacity goes from 10% to 100%, and leaves %s on",
  async (shading) => {
    useView.setState({ shading });
    await user.click(screen.getByRole("button", { name: "View options" }));
    const group = within(await screen.findByRole("group", { name: "Shaded with edges" }));
    const slider = group.getByRole("slider", { name: "Edge opacity" });
    expect(slider).toMatchObject({ value: "100", min: "10", max: "100" });

    fireEvent.change(slider, { target: { value: "30" } });

    expect(slider.getAttribute("aria-valuetext")).toBe("30%");
    expect(useView.getState()).toMatchObject({ shading, edgeOpacity: 0.3 });
  },
);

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
