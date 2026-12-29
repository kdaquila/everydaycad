import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { useView } from "@/view/view";

import { ViewBar } from "./ViewBar";

const user = userEvent.setup({ delay: null });

beforeEach(() => {
  openForTest();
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
    ["Section view", "Section"],
    ["Orthographic", "Zoom to fit"],
    ["X-ray", "Wireframe", "Shaded", "Shaded with edges", "Material preview", "View options"],
  ]);
});

test("the options work with only the keyboard, stay open and never change the mode", async () => {
  screen.getByRole("button", { name: "View options" }).focus();
  await user.keyboard("{Enter}");
  const options = await screen.findByRole("dialog", { name: "View options" });
  const show = within(within(options).getByRole("group", { name: "Show" }));
  const lights = within(within(options).getByRole("radiogroup", { name: "Light" }));

  show.getByRole("checkbox", { name: "Grid" }).focus();
  await user.keyboard(" ");
  await user.tab();
  expect(document.activeElement).toBe(show.getByRole("checkbox", { name: "Axes" }));
  await user.keyboard(" ");
  await user.tab();
  expect(document.activeElement).toBe(within(options).getByRole("slider"));
  await user.tab();
  expect(document.activeElement).toBe(lights.getByRole("radio", { name: "Studio" }));
  await user.keyboard("{ArrowDown}");

  expect(useWindow.getState()).toMatchObject({ showGrid: false, showAxes: false });
  expect(useView.getState()).toMatchObject({ shading: "edges", light: "workshop" });
  expect(lights.getByRole("radio", { name: "Workshop" })).toHaveProperty("checked", true);
  expect(options.isConnected).toBe(true);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "View options" }));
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
