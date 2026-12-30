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
import { showPanel } from "@/state/window";
import { flyTo, heading, isOrthographic, switchProjection, useView } from "@/view/view";

import { cameraAt, nearestShape, poseOf } from "./pose";
import { activeCamera, useCameras } from "./state";

/** Where the view is, or where it is on its way to. */
function viewNow(shape: Camera["shape"]): CameraView {
  const { pose, orthographic, facing } = heading();
  return cameraAt(pose, orthographic || facing, shape);
}

function nextName() {
  const names = new Set(currentDocument()?.cameras?.map(({ name }) => name));
  let number = 1;
  while (names.has(`Camera ${number}`)) number++;
  return `Camera ${number}`;
}

/** Saves the current view, and lets you type a name for it. */
export function saveCamera() {
  if (whyNoDocument()) return;
  const shape = activeCamera()?.shape ?? nearestShape(useView.getState().aspect);
  const camera = addCamera(nextName(), viewNow(shape));
  if (!camera) return;
  useCameras.setState({ active: camera.id, renaming: camera.id });
  showPanel("cameras");
}

/** Takes the 3D view to a camera. */
export function goTo(id: string) {
  const camera = cameraIn(currentDocument(), id);
  if (!camera) return;
  useCameras.setState({ active: id });
  flyTo(poseOf(camera), undefined, { orthographic: camera.lens === "orthographic" });
}

export function updateCamera({ id, shape }: Camera) {
  changeCamera(id, viewNow(shape));
  useCameras.setState({ active: id });
}

export function copyCamera(id: string) {
  const copy = duplicateCamera(id);
  if (copy) useCameras.setState({ renaming: copy.id });
}

export const setShape = (camera: Camera, shape: Camera["shape"]) =>
  changeCamera(camera.id, { ...camera, shape });

/** The 3D view goes along, so that the edge is still around what will be in the picture. */
export function setLens(camera: Camera, lens: Camera["lens"]) {
  const isFlat = lens === "orthographic";
  const { lens: _, ...others } = camera;
  changeCamera(camera.id, { ...others, ...(isFlat && { lens }) });
  if (isOrthographic({ ...useView.getState(), ...heading() }) !== isFlat) switchProjection();
}

export const whyNotEdge = () => (activeCamera() ? undefined : "Save a camera or go to one first.");
export const switchEdge = () => useCameras.setState(({ showsEdge }) => ({ showsEdge: !showsEdge }));
