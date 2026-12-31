import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { areAxesShown } from "@/hiding/mode";
import { useRender } from "@/render/state";
import { closeSection } from "@/section/mode";
import { boxForTest } from "@/section/solidsForTest";
import { useSection } from "@/section/state";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { isOrthographic, useView } from "@/view/view";

import { ViewBar } from "./ViewBar";

const user = userEvent.setup({ delay: null });

beforeEach(() => {
  openForTest();
  useSection.setState(useSection.getInitialState(), true);
  useRender.setState(useRender.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ shading: "edges", light: "studio", edgeOpacity: 1, xray: false });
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
    ["Show", "Grid✓", "Axes✓"],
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
  while (seen.at(-1) !== "SELECT" && seen.length < 20) {
    if (seen.length) await user.tab();
    const now = document.activeElement;
    seen.push(now?.getAttribute("aria-label") ?? now?.tagName);
    if (["Orthographic", "Grid", "Axes"].includes(seen.at(-1) ?? "")) await user.keyboard(" ");
  }
  expect(seen).toEqual([
    "Reset view",
    "Zoom to fit",
    "Orthographic",
    "Section view",
    "Edit section",
    "Flip section",
    "Grid",
    "Axes",
    "Edge opacity",
    "SELECT",
  ]);
  await user.selectOptions(within(options).getByRole("combobox", { name: "Light" }), "Workshop");

  expect(isOrthographic(useView.getState())).toBe(!wasOrthographic);
  expect(useWindow.getState().showGrid).toBe(false);
  expect(areAxesShown()).toBe(false);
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
  expect(options.getAllByText("Close the render first.")).toHaveLength(10);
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
