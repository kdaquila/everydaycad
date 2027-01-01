import type { Camera } from "@/format";
import type { CameraView } from "@/state/edits";
import {
  addCamera,
  cameraIn,
  changeCamera,
  currentDocument,
  duplicateCamera,
  whyNoDocument,
} from "@/state/file";
import { isRendering, type Render, useRender } from "@/render/state";
import { say, showPanel } from "@/state/window";
import { axes } from "@/view/orbit";
import { measure } from "@/view/RealLights";
import { heading, leaveCamera, useView, wideOf } from "@/view/view";

import { cameraAt, movedBack, nearestShape, ratioOf, shapeAround } from "./pose";
import { activeCamera, lookThrough, useCameras } from "./state";

/** The panel stays open during a render, which locks the view. Says so if something would change that. */
function isLocked() {
  if (isRendering()) say("Close the snapshot first.");
  return isRendering();
}

/** Where the view is, or where it is on its way to. */
function viewNow(shape: Camera["shape"]): CameraView {
  const { pose, orthographic, facing } = heading();
  const { aspect } = useView.getState();
  const frame = useCameras.getState().showsEdge ? ratioOf(shape) : undefined;
  // The view still shows more after leaving a camera. What the next one shows is never less than that.
  const more = Math.max(1, (pose.wide ?? 1) / wideOf({ frame, aspect }));
  const from = { ...pose, distance: pose.distance * more };
  return cameraAt(from, orthographic || facing, shape);
}

/** How far away the last thing in a snapshot can be, with the shadows, which reach 3 times as far. The
 * ground is under all of each part, also of one that is cut open. */
function farthestIn({ parts }: Render) {
  const { pose } = heading();
  const around = measure(parts.map((part) => ({ ...part, solid: part.whole })));
  if (!around) return pose.distance;
  const toCenter = pose.target.clone().sub(around.center).dot(axes(pose).back);
  return pose.distance + toCenter + around.radius * 3;
}

/**
 * The view that a snapshot was made from, which is locked since then. All of its picture is in that of
 * the camera, which has the best shape for that if it has none yet. The 3D view can have another shape
 * by now, as the panels can still be folded.
 */
function viewOfSnapshot(render: Render, its?: Camera["shape"]): CameraView {
  const { pose, orthographic, facing } = heading();
  const { frame, aspect } = useView.getState();
  const { ratio = frame ?? aspect } = render;
  // With the edge of a camera's picture, it is only of what is inside that.
  const through = frame === undefined ? undefined : activeCamera()?.shape;
  const wide = through ? 1 : (pose.wide ?? 1);
  const shape = its ?? through ?? shapeAround(ratio);
  const more = wide * Math.max(1, ratio / ratioOf(shape));
  const isFlat = orthographic || facing;
  return cameraAt(movedBack(pose, more, isFlat, farthestIn(render)), isFlat, shape);
}

function nextName() {
  const names = new Set(currentDocument()?.cameras?.map(({ name }) => name));
  let number = 1;
  while (names.has(`Camera ${number}`)) number++;
  return `Camera ${number}`;
}

/** Saves the current view, looks through that camera, and lets you type a name for it. A snapshot
 * stays as it is, so the view doesn't go to the camera then. */
export function saveCamera() {
  if (whyNoDocument()) return;
  const { render } = useRender.getState();
  const shape = activeCamera()?.shape ?? nearestShape(useView.getState().aspect);
  const camera = addCamera(nextName(), render ? viewOfSnapshot(render) : viewNow(shape));
  if (!camera) return;
  if (!render) lookThrough(camera);
  useCameras.setState({ renaming: camera.id });
  showPanel("cameras");
}

/** Takes the 3D view to a camera. */
export function goTo(id: string) {
  const camera = cameraIn(currentDocument(), id);
  if (camera && !isLocked()) lookThrough(camera);
}

/** Back to the free view, which stays where it is. Gives back whether there was a camera to leave. */
export function leave() {
  if (!activeCamera() || isRendering()) return false;
  leaveCamera();
  return true;
}

/** Gives a camera the view as it is now, and looks through it again, unless there is a snapshot. */
export function moveCameraHere({ id, shape }: Camera) {
  const { render } = useRender.getState();
  changeCamera(id, render ? viewOfSnapshot(render, shape) : viewNow(shape));
  if (!render) goTo(id);
}

export function copyCamera(id: string) {
  const copy = duplicateCamera(id);
  if (copy) useCameras.setState({ renaming: copy.id });
}

export function setShape(camera: Camera, shape: Camera["shape"]) {
  if (!isLocked()) changeCamera(camera.id, { ...camera, shape });
}

/** The 3D view goes along, as it looks through this camera. */
export function setLens(camera: Camera, lens: Camera["lens"]) {
  if (isLocked()) return;
  const { lens: _, ...others } = camera;
  changeCamera(camera.id, { ...others, ...(lens === "orthographic" && { lens }) });
}

export const whyNotEdge = () => (activeCamera() ? undefined : "Save a camera or go to one first.");
export function switchEdge() {
  if (!isLocked()) useCameras.setState(({ showsEdge }) => ({ showsEdge: !showsEdge }));
}
