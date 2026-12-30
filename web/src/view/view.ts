import { Box3, Vector3 } from "three";
import { create } from "zustand";

import { shownParts } from "@/model/open";

import type { Light } from "./looks";
import { between, fit, HOME, isSquare, lookFrom, opposite, type Pose, turn, zoom } from "./orbit";

/** The camera is part of the window, not the file, so moving it can't be undone or saved. */
export interface View {
  pose: Pose;
  /** Parallel lines stay parallel, because someone asked for it. */
  orthographic: boolean;
  /** The same, but only until the view turns away from the side it faces. */
  facing: boolean;
  aspect: number;
  /** With "realistic" you see what the parts look like in real life, in the light that was picked. */
  shading: "wireframe" | "shaded" | "edges" | "realistic";
  light: Light;
  /** How strong the lines of "edges" are, up to 1. */
  edgeOpacity: number;
  /** Whether you can see and click through the parts. */
  xray: boolean;
}

export const useView = create<View>(() => ({
  pose: HOME,
  orthographic: false,
  facing: false,
  aspect: 1,
  shading: "edges",
  light: "studio",
  edgeOpacity: 1,
  xray: false,
}));
const { getState: get, setState: set } = useView;

export const isOrthographic = (view: View) => view.orthographic || view.facing;

/** How much of a part covers what is behind it with X-ray on, from 0 to 1. */
export const XRAY_OPACITY = 0.42;

/** How long the axes are, in millimeters. */
export const AXIS_SIZE = 65;
const originBox = new Box3(new Vector3(), new Vector3(AXIS_SIZE, AXIS_SIZE, AXIS_SIZE));

const FLIGHT_MS = 300;
/** The move that is under way, and where it ends. */
let flight: Pick<View, "pose" | "facing"> | undefined;
let frame = 0;

function stop() {
  cancelAnimationFrame(frame);
  flight = undefined;
}

/** Where the view is heading, so that quick key presses add up. */
export const heading = () => flight ?? get();
const isTurned = (from: Pose, to: Pose) =>
  from.yaw !== to.yaw || from.pitch !== to.pitch || from.roll !== to.roll;

/** Moves with the mouse, at once. */
export function moveTo(pose: Pose) {
  const turned = isTurned(get().pose, pose);
  stop();
  set(turned ? { pose, facing: false } : { pose });
}

/** `isFlat` says that it faces something squarely, which it otherwise only knows of the six sides. */
export function flyTo(pose: Pose, isFlat?: boolean) {
  const from = get().pose;
  // Only turning decides this, so zooming keeps the perspective that was chosen.
  const facing = isFlat ?? (isTurned(heading().pose, pose) ? isSquare(pose) : heading().facing);
  stop();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    set({ pose, facing });
    return;
  }
  flight = { pose, facing };
  if (!facing) set({ facing });
  const start = performance.now();
  const step = (now: number) => {
    const time = Math.min(Math.max((now - start) / FLIGHT_MS, 0), 1);
    if (time === 1 && flight) {
      set(flight);
      stop();
      return;
    }
    set({ pose: between(from, pose, 1 - (1 - time) ** 3) });
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

/** Zooms with the wheel. During a turn it changes where the turn ends, instead of stopping it. */
export function zoomAt(factor: number, pointer: { right: number; up: number }) {
  const pose = zoom(heading().pose, factor, pointer);
  if (flight) flyTo(pose);
  else moveTo(pose);
}

export const goHome = () => flyTo(HOME);
export const face = (x: number, y: number, z: number) => flyTo(lookFrom(heading().pose, x, y, z));
export const turnBy = (yaw: number, pitch: number) => flyTo(turn(heading().pose, yaw, pitch));
export const turnAround = () => flyTo(opposite(heading().pose));
export const zoomBy = (factor: number) => flyTo(zoom(heading().pose, factor));

/** The box around every part, which is empty while there are none. */
export function boxOfParts() {
  const box = new Box3();
  const point = new Vector3();
  for (const { solid } of shownParts()) {
    for (let i = 0; i < solid.positions.length; i += 3)
      box.expandByPoint(point.fromArray(solid.positions, i));
  }
  return box;
}

/** The same, or a box at the origin while there are no parts. */
export function boxOfAll() {
  const box = boxOfParts();
  return box.isEmpty() ? originBox : box;
}

/** This view, moved so that all of every part is in it, or the origin while there are none. */
export const fitted = (from: Pose) => fit(from, boxOfAll(), get().aspect);

export const zoomToFit = () => flyTo(fitted(heading().pose));

export function switchProjection() {
  const wasOrthographic = isOrthographic(get());
  if (flight) flight.facing = false;
  set({ orthographic: !wasOrthographic, facing: false });
}
