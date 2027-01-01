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
import { isRendering } from "@/render/state";
import { say, showPanel } from "@/state/window";
import { heading, leaveCamera, useView, wideOf } from "@/view/view";

import { cameraAt, nearestShape, ratioOf } from "./pose";
import { activeCamera, lookThrough, useCameras } from "./state";

/** The panel stays open during a render, which locks the view. Says so if that is in the way. */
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

function nextName() {
  const names = new Set(currentDocument()?.cameras?.map(({ name }) => name));
  let number = 1;
  while (names.has(`Camera ${number}`)) number++;
  return `Camera ${number}`;
}

/** Saves the current view, looks through that camera, and lets you type a name for it. */
export function saveCamera() {
  if (whyNoDocument() || isLocked()) return;
  const shape = activeCamera()?.shape ?? nearestShape(useView.getState().aspect);
  const camera = addCamera(nextName(), viewNow(shape));
  if (!camera) return;
  lookThrough(camera);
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

/** Gives a camera the view as it is now, and looks through it again. */
export function moveCameraHere({ id, shape }: Camera) {
  if (isLocked()) return;
  changeCamera(id, viewNow(shape));
  goTo(id);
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
