import { Box3, Vector3 } from "three";
import { create } from "zustand";

import { between, fit, HOME, isSquare, lookFrom, opposite, type Pose, turn, zoom } from "./orbit";

/** The camera is part of the window, not the file, so moving it can't be undone or saved. */
interface View {
  pose: Pose;
  /** Parallel lines stay parallel, because someone asked for it. */
  orthographic: boolean;
  /** The same, but only until the view turns away from the side it faces. */
  facing: boolean;
  aspect: number;
}

export const useView = create<View>(() => ({
  pose: HOME,
  orthographic: false,
  facing: false,
  aspect: 1,
}));
const { getState: get, setState: set } = useView;

export const isOrthographic = (view: View) => view.orthographic || view.facing;

/** How far the origin planes reach, in millimeters. */
export const PLANE_SIZE = 50;
const originBox = new Box3(new Vector3(), new Vector3(PLANE_SIZE, PLANE_SIZE, PLANE_SIZE));

const FLIGHT_MS = 300;
let destination: Pose | undefined;
let frame = 0;

function stop() {
  cancelAnimationFrame(frame);
  destination = undefined;
}

/** Moves with the mouse, at once. */
export function moveTo(pose: Pose) {
  const turned = pose.yaw !== get().pose.yaw || pose.pitch !== get().pose.pitch;
  stop();
  set(turned ? { pose, facing: false } : { pose });
}

/** Where the view is heading, so that quick key presses add up. */
const heading = () => destination ?? get().pose;

export function flyTo(to: Pose) {
  const from = get().pose;
  const facing = isSquare(to);
  stop();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    set({ pose: to, facing });
    return;
  }
  destination = to;
  // Going from one square view to the same one, for instance to zoom, needs no perspective.
  if (!facing) set({ facing });
  const start = performance.now();
  const step = (now: number) => {
    const time = Math.min(Math.max((now - start) / FLIGHT_MS, 0), 1);
    if (time === 1) {
      stop();
      set({ pose: to, facing });
      return;
    }
    set({ pose: between(from, to, 1 - (1 - time) ** 3) });
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

export const goHome = () => flyTo(HOME);
export const face = (x: number, y: number, z: number) => flyTo(lookFrom(heading(), x, y, z));
export const turnBy = (yaw: number, pitch: number) => flyTo(turn(heading(), yaw, pitch));
export const turnAround = () => flyTo(opposite(heading()));
export const zoomBy = (factor: number) => flyTo(zoom(heading(), factor));
export const zoomToFit = () => flyTo(fit(heading(), originBox, get().aspect));

export function switchProjection() {
  const wasOrthographic = isOrthographic(get());
  set({ orthographic: !wasOrthographic, facing: false });
}
