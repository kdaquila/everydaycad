import { beforeEach, expect, test, vi } from "vite-plus/test";

import { HOME } from "./orbit";
import { onDrag } from "./useMouse";
import { face, goHome, isOrthographic, switchProjection, useView, zoomAt, zoomBy } from "./view";

const view = useView.getState;
const middle = { right: 0, up: 0 };
const landed = (pitch: number) =>
  vi.waitFor(() => expect(view().pose.pitch).toBeCloseTo(pitch, 6), { timeout: 2000 });

beforeEach(async () => {
  goHome();
  await landed(HOME.pitch);
  useView.setState({ orthographic: false, facing: false });
});

test("zooming keeps the perspective that was chosen", async () => {
  face(0, 0, 1);
  await landed(Math.PI / 2);
  await vi.waitFor(() => expect(isOrthographic(view())).toBe(true));

  switchProjection();
  const { distance } = view().pose;
  zoomBy(0.5);
  await vi.waitFor(() => expect(view().pose.distance).toBeCloseTo(distance / 2));
  expect(isOrthographic(view())).toBe(false);
});

test("scrolling during a turn still finishes the turn", async () => {
  face(0, 0, 1);
  zoomAt(0.5, middle);

  await landed(Math.PI / 2);
  await vi.waitFor(() => expect(view().pose.distance).toBeCloseTo(HOME.distance / 2));
});

test("a drag ends when the mouse comes back with no button held", () => {
  const element = document.createElement("div");
  element.setPointerCapture = () => undefined;
  const moves: number[] = [];
  onDrag(element, (dx) => moves.push(dx));
  const send = (type: string, clientX: number, buttons: number) =>
    element.dispatchEvent(new PointerEvent(type, { clientX, buttons }));

  send("pointerdown", 0, 1);
  send("pointermove", 10, 1);
  send("pointermove", 50, 0);
  send("pointermove", 90, 0);

  expect(moves).toEqual([10]);
});
