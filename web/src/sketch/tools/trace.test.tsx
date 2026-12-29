import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Texture } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import type { Picture, Position, Sketch } from "@/format";
import { changeSketch, currentDocument, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { startTool } from "../mode";
import { putPicture, usePictures } from "../pictures";
import { ORIGIN_PLANES, toPixel } from "../plane";
import { useSketch } from "../state";
import { drawingTools } from "../tools";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];
const view = () => screen.getByRole("region", { name: "3D view" });

beforeEach(async () => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  openForTest();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  await user.keyboard("s{Enter}");
});
afterEach(() => {
  for (const tool of drawingTools.values()) tool.leave?.();
  cleanup();
  vi.restoreAllMocks();
  usePictures.setState({ loaded: {} });
});

const over = (at: Position) => {
  const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view()));
  return { clientX: x, clientY: y, x, y };
};
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
async function move(at: Position, buttons = 0) {
  fireEvent.pointerMove(view(), { ...over(at), buttons });
  await nextFrame();
}
async function drag(from: Position, ...places: Position[]) {
  await move(from);
  fireEvent.pointerDown(view(), { ...over(from), button: 0, buttons: 1 });
  for (const at of places) await move(at, 1);
  fireEvent.pointerUp(view(), { ...over(places.at(-1) ?? from), button: 0 });
  await nextFrame();
}

function sketch(): Sketch {
  const step = currentDocument()?.steps[0];
  if (step?.kind !== "sketch") throw new Error("There is no sketch.");
  return step;
}
const picture = () => sketch().picture;
const near = (values: number[]) => values.map((each): unknown => expect.closeTo(each, 3));

const FIRST: Picture = { file: "side-1a2b3c4d.png", at: [0, 0], size: [40, 20], fade: 0.5 };
function trace(start: Picture | null = FIRST) {
  act(() => {
    usePictures.setState({ loaded: { [FIRST.file]: new Texture() } });
    if (start) changeSketch(sketch().id, (now) => ({ ...now, picture: start }));
    startTool("trace");
  });
}
async function type(label: string, text: string) {
  act(() => screen.getByRole("textbox", { name: new RegExp(`^${label}`) }).focus());
  await user.keyboard(`{Control>}a{/Control}${text}{Enter}`);
}
const answer = (body: string, status = 200) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status })),
  );

test("a new picture goes behind the sketch, and one undo takes it away", async () => {
  trace(null);
  expect(screen.getByRole("button", { name: "Pick a picture" })).toBeTruthy();
  answer('{"name":"side-1a2b3c4d.png","width":400,"height":100}');
  await act(() => putPicture(new File(["x"], "Side.png")));
  expect(fetch).toHaveBeenCalledWith("/pictures?name=Side.png&folder=folder", expect.anything());
  const [wide, high] = picture()!.size;
  expect(picture()).toMatchObject({ file: "side-1a2b3c4d.png", fade: 0.5 });
  expect(high).toBeCloseTo(wide / 4, 5);
  act(() => void undo());
  expect(picture()).toBeUndefined();
});

test("what the server says about a picture that it can't take is shown", async () => {
  trace(null);
  answer("That isn't a picture that works here. Use PNG, JPEG or WebP.", 400);
  await act(() => putPicture(new File(["x"], "a.svg")));
  expect(useWindow.getState().notice).toMatch(/Use PNG, JPEG or WebP/);
  expect(picture()).toBeUndefined();
});

test("dragging moves it, in one step", async () => {
  trace();
  await drag([5, 5], [8, 5], [15, 9]);
  expect(picture()?.at).toEqual(near([10, 4]));
  act(() => void undo());
  expect(picture()).toEqual(FIRST);
  // Beside it there is nothing to move.
  await drag([30, 5], [35, 5]);
  expect(picture()).toEqual(FIRST);
});

test("two places and their distance give it its real size", async () => {
  trace();
  await user.click(screen.getByRole("button", { name: "Set real size" }));
  await drag([-10, 0]);
  await drag([10, 0]);
  await type("Distance", "60");
  expect(picture()?.size).toEqual(near([120, 60]));
  expect(picture()?.at).toEqual(near([20, 0]));
  expect(screen.queryByRole("textbox", { name: /^Distance/ })).toBeNull();
});

test("places that were clicked don't count for a picture that changed since", async () => {
  trace();
  await user.click(screen.getByRole("button", { name: "Set real size" }));
  await drag([-10, 0]);
  await drag([10, 0]);
  await type("Width", "80");
  expect(screen.queryByRole("textbox", { name: /^Distance/ })).toBeNull();
  await drag([-20, 0]);
  await drag([20, 0]);
  await type("Distance", "60");
  expect(picture()?.size).toEqual(near([120, 60]));
});

test("its width, turn and fade can be set, and it can be taken away", async () => {
  trace();
  await type("Width", "80");
  expect(picture()?.size).toEqual([80, 40]);
  await type("Turn", "90");
  expect(picture()?.turn).toBe(90);
  await type("Width", "-3");
  expect(picture()?.size).toEqual([80, 40]);
  expect(screen.getByText("This has to be more than 0.")).toBeTruthy();

  const fade = screen.getByLabelText("Fade");
  fireEvent.change(fade, { target: { value: "0.6" } });
  fireEvent.change(fade, { target: { value: "0.8" } });
  expect(picture()?.fade).toBe(0.5);
  fireEvent.pointerUp(fade);
  expect(picture()?.fade).toBe(0.8);
  act(() => void undo());
  expect(picture()?.fade).toBe(0.5);

  await user.click(screen.getByRole("button", { name: "Remove" }));
  expect(picture()).toBeUndefined();
});

test("one that is missing offers to be picked again, and keeps its place", async () => {
  trace({ ...FIRST, at: [3, 4], turn: 10 });
  act(() => startTool("select"));
  act(() => usePictures.setState({ loaded: { [FIRST.file]: "missing" } }));
  expect(screen.getByText(/side-1a2b3c4d\.png isn't in the folder/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pick again" })).toBeTruthy();
  answer('{"name":"other-5e6f7a8b.jpg","width":100,"height":100}');
  await act(() => putPicture(new File(["x"], "Other.jpg")));
  expect(picture()).toEqual({
    file: "other-5e6f7a8b.jpg",
    at: [3, 4],
    size: [40, 40],
    turn: 10,
    fade: 0.5,
  });
  expect(screen.queryByRole("button", { name: "Pick again" })).toBeNull();
});
