import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vite-plus/test";

import { rowForTest } from "@/list/rowForTest";
import { App } from "@/App";
import type { Position, Sketch } from "@/format";
import { settled } from "@/sketch/engineForTest";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { currentDocument } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { fileWith } from "./sketchForTest";

/* The mouse and keyboard in the whole page, with one sketch open. */

export const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];

export async function openInPage(sketch: Sketch) {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  openForTest(fileWith(sketch));
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  await user.dblClick(rowForTest("steps", sketch.name));
  // A real press on the view takes the keyboard away from the list.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  await nextFrame();
  await act(settled);
}

const view = () => screen.getByRole("region", { name: "3D view" });
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));

export function sketchNow() {
  const step = currentDocument()?.steps.at(-1);
  if (step?.kind !== "sketch") throw new Error("The sketch is gone.");
  return step;
}

const over = (at: Position) => {
  const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view()));
  return { clientX: x, clientY: y, x, y };
};

export function move(at: Position) {
  fireEvent.pointerMove(view(), { ...over(at), buttons: 0 });
  return nextFrame();
}

/** Presses the button, does something while it is down, and lets go. */
export async function hold(from: Position, to: Position, meanwhile: () => unknown) {
  await move(from);
  fireEvent.pointerDown(view(), { ...over(from), button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...over(to), buttons: 1 });
  await nextFrame();
  await act(settled);
  await meanwhile();
  fireEvent.pointerUp(view(), { ...over(to), button: 0 });
  await nextFrame();
  await act(settled);
}

/** Presses the button at the first place, and lets go at the last one. */
export async function drag(...places: Position[]) {
  const [from, ...others] = places;
  await move(from!);
  fireEvent.pointerDown(view(), { ...over(from!), button: 0, buttons: 1 });
  for (const at of others) {
    fireEvent.pointerMove(view(), { ...over(at), buttons: 1 });
    await nextFrame();
    await act(settled);
  }
  fireEvent.pointerUp(view(), { ...over(places.at(-1)!), button: 0 });
  await nextFrame();
  await act(settled);
}

export async function click(at: Position, keys: { shiftKey?: boolean } = {}) {
  await move(at);
  const mouse = { ...over(at), ...keys };
  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), { ...mouse, button: 0 });
  fireEvent.click(view(), mouse);
  await nextFrame();
  await act(settled);
}

export async function doubleClick(at: Position) {
  await click(at);
  await click(at);
  fireEvent.doubleClick(view(), over(at));
  await nextFrame();
}

export async function rightClick(at: Position) {
  await move(at);
  fireEvent.pointerDown(view(), { ...over(at), button: 2, buttons: 2 });
  fireEvent.pointerUp(view(), { ...over(at), button: 2 });
  fireEvent.contextMenu(view(), over(at));
  await nextFrame();
}

/** The panel of what is selected. */
export const panel = () => within(screen.getByRole("region", { name: "Selection" }));

/** Clicks something in that panel. Not with a real press, as nothing has a place in this page. */
export async function choose(name: RegExp) {
  fireEvent.click(panel().getByRole("button", { name }));
  await act(settled);
}
