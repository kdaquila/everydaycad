import { Box3, Vector3 } from "three";
import { create } from "zustand";

import { partsAround } from "@/section/shown";

import type { Light } from "./looks";
import {
  between,
  fit,
  HOME,
  isSquare,
  lookFrom,
  opposite,
  type Pose,
  settled,
  turn,
  widened,
  zoom,
} from "./orbit";

/** Where someone looks from is part of the window, not the file, so moving can't be undone. Cameras that
 * someone saves are in the file, and `cameras/` goes between the two. */
export interface View {
  pose: Pose;
  /** Parallel lines stay parallel, because someone asked for it. */
  orthographic: boolean;
  /** The same, but only until the view turns away from the side it faces. */
  facing: boolean;
  aspect: number;
  /** How wide the picture of a camera is to how high, while its edge shows. It is as high as
   * `FIELD_OF_VIEW`, whatever the shape of the view is. */
  frame?: number;
  /** The id of the saved camera that it looks through, or is on its way to. Whatever moves the view
   * leaves it. Without one, the view is free. */
  camera?: string;
  /** With "realistic" you see what the parts look like in real life, in the light that was picked. */
  shading: "simple" | "realistic";
  light: Light;
  /** How far all of that light is turned around the vertical axis, in degrees, counterclockwise from above. */
  lightAngle: number;
  /** Whether the edges of the parts are drawn as lines. */
  edges: boolean;
  /** How strong those are, up to 1. */
  edgeStrength: number;
  /** How far you see through the faces: 0 is not at all, and with 1 they are gone. */
  transparency: number;
  /** What it goes back to when it is switched on again. */
  lastTransparency: number;
}

export const useView = create<View>(() => ({
  pose: HOME,
  orthographic: false,
  facing: false,
  aspect: 1,
  shading: "simple",
  light: "studio",
  lightAngle: 0,
  edges: true,
  edgeStrength: 1,
  transparency: 0,
  lastTransparency: 0.58,
}));
const { getState: get, setState: set } = useView;

export const isOrthographic = (view: View) => view.orthographic || view.facing;

/** With any transparency you can also click through the parts. */
export const isSeeThrough = () => get().transparency > 0;

export function switchTransparency() {
  const { transparency, lastTransparency } = get();
  if (transparency) set({ transparency: 0, lastTransparency: transparency });
  else set({ transparency: lastTransparency });
}

/** How long the axes are, in millimeters. */
export const AXIS_SIZE = 65;
const originBox = new Box3(new Vector3(), new Vector3(AXIS_SIZE, AXIS_SIZE, AXIS_SIZE));

/** A little is left around the picture, or you wouldn't see its edge. */
const AROUND = 1.1;
/** How many times more than a picture's height the view shows, so that all of the picture is in it. */
export const wideOf = ({ frame, aspect }: Pick<View, "frame" | "aspect">) =>
  frame === undefined ? 1 : Math.max(1, frame / aspect) * AROUND;

const FLIGHT_MS = 300;
/** The move that is under way, and where it ends. */
let flight: Pick<View, "pose" | "facing" | "orthographic"> | undefined;
let frame = 0;

function stop() {
  cancelAnimationFrame(frame);
  flight = undefined;
}

/** Where the view is now, with its middle as far away as what it last turned around. */
export const poseNow = () => settled(get().pose, isOrthographic(get()));
/** Where the view is heading, so that quick key presses add up. */
export const heading = () => flight ?? { ...get(), pose: poseNow() };
const isTurned = (from: Pose, to: Pose) =>
  from.yaw !== to.yaw || from.pitch !== to.pitch || from.roll !== to.roll;

/** What a free view has. Its `Pose.wide` stays as it was, or leaving a camera would make a jump. */
const FREE = { camera: undefined, frame: undefined };
/** Stops looking through a camera. The view stays where it is, or still gets to where it's heading. */
export const leaveCamera = () => set(FREE);

useView.subscribe((now, before) => {
  if (now.camera === undefined) return;
  if (now.frame === before.frame && now.aspect === before.aspect) return;
  const wide = wideOf(now);
  if (flight) flight.pose = widened(flight.pose, wide);
  else if ((now.pose.wide ?? 1) !== wide) set({ pose: widened(now.pose, wide) });
});

/** Moves with the mouse, at once. */
export function moveTo(pose: Pose) {
  const turned = isTurned(get().pose, pose);
  const { orthographic } = heading();
  stop();
  set({ ...FREE, pose, orthographic, ...(turned && { facing: false }) });
}

/**
 * `isFlat` says that it faces something squarely, which it otherwise only knows of the six sides.
 * `camera` is the saved one that it goes to, which comes with its own lens.
 */
export function flyTo(
  to: Pose,
  isFlat?: boolean,
  camera?: { id: string } & Pick<View, "orthographic">,
) {
  const from = poseNow();
  const pose = camera ? widened(to, wideOf(get())) : to;
  // Only turning decides this, so zooming keeps the perspective that was chosen.
  const isFacing = isTurned(heading().pose, pose) ? isSquare(pose) : heading().facing;
  const facing = camera ? false : (isFlat ?? isFacing);
  const { orthographic } = camera ?? heading();
  stop();
  set(camera ? { camera: camera.id } : FREE);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    set({ pose, facing, orthographic });
    return;
  }
  flight = { pose, facing, orthographic };
  // Lines only become parallel at the end, and stop being that at the start.
  if (!facing) set(orthographic ? { facing } : { facing, orthographic });
  const start = performance.now();
  const step = (now: number) => {
    const time = Math.min(Math.max((now - start) / FLIGHT_MS, 0), 1);
    if (time === 1 && flight) {
      set(flight);
      stop();
      return;
    }
    if (flight) set({ pose: between(from, flight.pose, 1 - (1 - time) ** 3) });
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

/** The box around every part that isn't hidden by its eye, which is empty while there are none. */
export function boxOfParts() {
  const box = new Box3();
  const point = new Vector3();
  for (const { solid } of partsAround()) {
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
  const wasOrthographic = isOrthographic({ ...get(), ...flight });
  if (flight) Object.assign(flight, { orthographic: !wasOrthographic, facing: false });
  set({ ...FREE, pose: poseNow(), orthographic: !wasOrthographic, facing: false });
}
